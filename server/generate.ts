/**
 * Erzeugt bzw. ändert eine Szene mit Claude (Structured Outputs → validiertes JSON).
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { GeneratedSceneSchema, NodeSchema, validateNodes, type SceneNode } from '../shared/scene.ts';
import { SYSTEM_PROMPT } from './prompt.ts';

export const DEFAULT_MODEL = 'claude-opus-5-5';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type Effort = (typeof EFFORTS)[number];

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

export const GenerateRequestSchema = z.object({
  prompt: z.string().trim().min(1, 'Bitte beschreibe, was erzeugt werden soll.').max(4000, 'Beschreibung ist zu lang (max. 4000 Zeichen).'),
  mode: z.enum(['create', 'modify']),
  scene: z
    .object({
      title: z.string().max(200),
      nodes: z.array(NodeSchema).max(2000),
    })
    .nullable()
    .optional(),
  image: z
    .object({
      mediaType: z.enum(IMAGE_TYPES),
      // ~5 MB Bild → ~6,7 MB Base64
      data: z.string().max(7_000_000, 'Bild ist zu groß (max. 5 MB).').regex(/^[A-Za-z0-9+/=]+$/, 'Bilddaten sind ungültig.'),
    })
    .nullable()
    .optional(),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

export interface GenerateResponse {
  title: string;
  summary: string;
  notes: string;
  nodes: SceneNode[];
  warnings: string[];
  model: string;
  /** Tokenverbrauch der Anfrage (für Kostenübersicht im Serverlog). */
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
}

/** Fehler mit HTTP-Status und für Nutzer verständlicher Meldung. */
export class GenerateError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function config(): { model: string; effort: Effort } {
  const model = process.env.TEXT2STL_MODEL?.trim() || DEFAULT_MODEL;
  const rawEffort = process.env.TEXT2STL_EFFORT?.trim() as Effort | undefined;
  const effort = rawEffort && EFFORTS.includes(rawEffort) ? rawEffort : 'medium';
  return { model, effort };
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // Liest ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN oder ein Profil aus `ant auth login`.
  client ??= new Anthropic({ timeout: 5 * 60 * 1000 });
  return client;
}

/** Nach dem Ändern der Zugangsdaten (z. B. API-Schlüssel in der Desktop-App) neu einlesen. */
export function resetClient(): void {
  client = null;
}

const AUTH_HINT_SERVER =
  'Keine gültigen Claude-Zugangsdaten gefunden. Im Terminal „ant auth login“ ausführen oder ANTHROPIC_API_KEY in der Datei .env setzen und den Server neu starten.';
const AUTH_HINT_DESKTOP =
  'Keine gültigen Claude-Zugangsdaten gefunden. Bitte unter ⚙ Einstellungen → „Claude-API-Schlüssel“ einen Schlüssel (sk-ant-…) eintragen.';
/** Die Desktop-App setzt TEXT2STL_DESKTOP=1; dort gibt es keine .env, sondern ein Eingabefeld. */
const authHint = () => (process.env.TEXT2STL_DESKTOP === '1' ? AUTH_HINT_DESKTOP : AUTH_HINT_SERVER);

function buildUserContent(req: GenerateRequest): Anthropic.Beta.BetaContentBlockParam[] {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (req.image) {
    content.push({ type: 'image', source: { type: 'base64', media_type: req.image.mediaType, data: req.image.data } });
  }
  if (req.mode === 'modify' && req.scene && req.scene.nodes.length > 0) {
    content.push({
      type: 'text',
      text: `Current model "${req.scene.title}" (JSON node list):\n${JSON.stringify(req.scene.nodes)}`,
    });
    content.push({ type: 'text', text: `Change the model as follows:\n${req.prompt}` });
  } else {
    content.push({ type: 'text', text: `Design this as a 3D-printable model:\n${req.prompt}` });
  }
  return content;
}

export async function generateScene(req: GenerateRequest): Promise<GenerateResponse> {
  const { model, effort } = config();
  const knownMeshIds = new Set(
    (req.scene?.nodes ?? []).flatMap((n) => (n.shape?.type === 'mesh' ? [n.shape.meshId] : [])),
  );

  let message;
  try {
    message = await getClient().beta.messages.parse({
      model,
      max_tokens: 16000,
      // Lehnt das Modell aus Sicherheitsgründen ab, übernimmt serverseitig ein Ausweichmodell.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      output_config: { effort, format: betaZodOutputFormat(GeneratedSceneSchema) },
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: buildUserContent(req) }],
    });
  } catch (err) {
    throw toGenerateError(err);
  }

  if (message.stop_reason === 'refusal') {
    throw new GenerateError(422, 'Die Anfrage wurde abgelehnt. Bitte formuliere die Idee anders.');
  }
  if (message.stop_reason === 'max_tokens') {
    throw new GenerateError(422, 'Das Modell wurde zu umfangreich. Bitte beschreibe es einfacher oder in Teilen.');
  }
  const parsed = message.parsed_output;
  if (!parsed) throw new GenerateError(502, 'Die KI-Antwort hatte kein gültiges Format. Bitte erneut versuchen.');

  let validated;
  try {
    validated = validateNodes(parsed.nodes, knownMeshIds);
  } catch (err) {
    throw new GenerateError(422, err instanceof Error ? err.message : 'Ungültiges Modell.');
  }
  if (validated.nodes.length === 0) throw new GenerateError(422, 'Die KI hat kein Objekt erzeugt. Bitte die Beschreibung präzisieren.');

  return {
    title: parsed.title.trim().slice(0, 120) || 'KI-Modell',
    summary: parsed.summary.trim(),
    notes: parsed.notes.trim(),
    nodes: validated.nodes,
    warnings: validated.warnings,
    model: message.model,
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    },
  };
}

function toGenerateError(err: unknown): GenerateError {
  if (err instanceof GenerateError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    console.warn('[generate] Zugang abgelehnt:', err.message);
    return new GenerateError(401, authHint());
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new GenerateError(429, 'Zu viele Anfragen – bitte kurz warten und erneut versuchen.');
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new GenerateError(400, `Die Anfrage wurde von der API abgelehnt: ${err.message}`);
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new GenerateError(504, 'Zeitüberschreitung bei der KI-Anfrage. Bitte erneut versuchen.');
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new GenerateError(502, 'Keine Verbindung zur Claude API. Internetverbindung prüfen.');
  }
  if (err instanceof Anthropic.APIError) {
    return new GenerateError(502, `Fehler der Claude API (${err.status ?? '?'}). Bitte später erneut versuchen.`);
  }
  // Ohne Zugangsdaten wirft der Client beim Anfragen einen allgemeinen Fehler.
  if (err instanceof Error && /api ?key|auth|credential/i.test(err.message)) {
    console.warn('[generate] Keine Zugangsdaten:', err.message);
    return new GenerateError(401, authHint());
  }
  if (err instanceof SyntaxError) {
    return new GenerateError(502, 'Die KI-Antwort war unvollständig. Bitte erneut versuchen.');
  }
  console.error('[generate] Unerwarteter Fehler:', err);
  return new GenerateError(500, 'Unerwarteter Fehler bei der Erzeugung.');
}
