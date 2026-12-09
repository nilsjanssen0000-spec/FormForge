# FormForge

Aus einer Idee in Worten wird ein **druckfertiges, editierbares 3D-Modell**. Die KI (Claude) entwirft das Objekt
parametrisch aus Grundkörpern und Booleschen Operationen. Im Editor lässt sich alles anpassen: Maße,
Positionen und Gruppen. Exportiert wird ein wasserdichtes STL – oder direkt druckfertiger G-Code aus dem
eingebauten Slicer.

## Desktop-App (macOS)

Fertiges Programm zum Installieren, ohne Terminal:

```bash
cd text-to-stl
npm install
npm run dist:mac
```

Das erzeugt `release/FormForge-1.0.0-arm64.dmg` (Apple Silicon). Den Installer öffnen und **FormForge** in den
Ordner „Programme“ ziehen. Beim ersten Start unter ⚙ **Einstellungen** (oder ⌘,) den Claude-API-Schlüssel
(`sk-ant-…`) eintragen. Er wird mit dem macOS-Schlüsselbund verschlüsselt im Benutzerordner gespeichert
(`~/Library/Application Support/FormForge/`) und gelangt nie in die Oberfläche. Projekte, Einstellungen und die
automatische Sicherung liegen ebenfalls dort.

- Die App ist ad hoc signiert, aber nicht von Apple beglaubigt. Auf dem Mac, auf dem sie gebaut wurde, startet sie
  normal. Auf einem anderen Mac blockiert macOS sie zunächst. Dann einmal mit Rechtsklick → **Öffnen** starten oder
  unter Systemeinstellungen → Datenschutz & Sicherheit → **Trotzdem öffnen** wählen. Ohne diese Warnung geht es
  nur mit einem kostenpflichtigen Apple-Developer-Zertifikat und Notarisierung.
- Nach einem Update fragt macOS eventuell einmal nach Zugriff auf den Schlüsselbundeintrag
  „FormForge Safe Storage“. Dann **Immer erlauben** wählen.
- Umstieg von der früheren App „Text to STL“: Projekte und Einstellungen werden beim ersten Start übernommen,
  der API-Schlüssel nicht (er ist an den alten App-Namen gebunden). Ihn also einmal neu eintragen.
- `npm run desktop` startet die App zum Ausprobieren ohne Installer. Dabei wird auch die `.env` gelesen.
- Intern startet die App den lokalen Server auf `127.0.0.1:51807`. Ein fester Port ist nötig, damit die
  automatische Sicherung erhalten bleibt. Ist er belegt, weicht die App auf einen freien Port aus.

## Im Browser starten (Entwicklung)

```bash
cd text-to-stl
npm install
npm run dev
```

Dann **http://localhost:5180** öffnen.

Produktiv (ohne Dev-Server): `npm run build && npm start` (Port über `PORT`, Standard 5180).

### Zugang zur Claude API (für den KI-Generator)

Eine der beiden Varianten:

1. **Browser-Anmeldung:** `ant auth login` im Terminal (Claude-Console-Konto, kein Schlüssel nötig).
2. **API-Schlüssel:** `.env.example` nach `.env` kopieren und `ANTHROPIC_API_KEY=…` eintragen.

Danach den Server neu starten. Der Schlüssel bleibt auf dem Server und wird nie an den Browser geschickt.
Ohne Zugang funktionieren Editor, Vorlagen, Import und Export trotzdem. Nur der KI-Generator meldet dann,
was fehlt.

Optional in `.env`: `TEXT2STL_MODEL` (Standard `claude-opus-5-5`) und `TEXT2STL_EFFORT`
(`low` … `max`, Standard `medium`; höher heißt gründlicher, aber langsamer und teurer).
Lehnt das Modell eine Anfrage ab, übernimmt serverseitig automatisch ein Ausweichmodell
(`fallbacks: "default"`).

**Kosten und Dauer** (gemessen mit `claude-opus-5-5`, Aufwand `medium`): je Modell 20–75 s, 2.500–7.100 Ausgabe-Tokens.
Das sind etwa 0,05–0,17 US-Dollar ($4 / $20 je Mio. Ein-/Ausgabe-Tokens). Die Anweisungen an die KI werden
zwischengespeichert, deshalb sind Folgeanfragen innerhalb von 5 Minuten etwas günstiger. Der Server schreibt Dauer und
Tokenverbrauch jeder Anfrage ins Terminal.

## Funktionen

**KI-Generator**
- *Neu erzeugen:* Beschreibung → Modell. Maße im Text werden übernommen, sonst realistische Größen.
- *Aktuelles ändern:* z. B. „20 % größer, zwei Schraubenlöcher M4 hinzufügen“. Die KI bekommt das aktuelle
  Modell und gibt eine geänderte Fassung zurück.
- *Referenzbild:* Skizze oder Foto per Schaltfläche, Drag & Drop oder Einfügen (PNG/JPEG/WebP/GIF, max. 5 MB).
- Liste der erzeugten Versionen zum Wiederherstellen; Abbrechen laufender Anfragen.

**Editor**
- Grundformen: Quader (mit Kantenradius), Zylinder/Kegel/Prisma, Kugel, Torus, Rohr,
  extrudiertes Polygon (mit Verdrehung/Verjüngung), Rotationskörper (Profil) und **metrisches Gewinde**
  (außen oder innen, mit Fase und einstellbarem Spiel).
- Gruppen mit **Vereinigen**, **Abziehen** (erstes minus Rest) und **Schnittmenge**, beliebig verschachtelt.
- Gizmo zum Verschieben, Drehen und Skalieren (W/E/R), Raster, lokale/globale Achsen.
- Klick wählt das Objekt. Erneuter Klick geht eine Ebene tiefer, Doppelklick wählt die Grundform.
  Abgezogene Teile werden bei Auswahl als Umriss sichtbar.
- Objektbaum mit Drag & Drop (in Gruppen ziehen), Sichtbarkeit, Reihenfolge.
- Eigenschaften-Panel mit allen Maßen, Punktlisten für Polygon/Profil, Position/Drehung/Skalierung, Spiegeln.
- Rückgängig/Wiederholen, automatische Sicherung im Browser, Projektdateien (`.t2s.json`).
- **Schnittansicht** (◧, Taste S): Modell entlang X, Y oder Z aufschneiden, Schnittflächen rot gefüllt.
- **Messen** (📏, Taste M): zwei Punkte anklicken → Abstand und ΔX/ΔY/ΔZ. Ecken rasten ein, Esc beendet.

**Generatoren**
- *Gewinde:* Sechskant- und Zylinderschrauben (Innensechskant), Schraube mit passender Mutter, Mutter,
  Gewindestange und Gewindeloch (zum Abziehen) für ISO-Regelgewinde M3–M20. Das Spiel wird auf Schraube
  (⅓) und Mutter (⅔) verteilt; Standard 0,3 mm.
- *Aufbewahrungsboxen:* Fächerbox (Spalten × Reihen), Stapelbox mit Fuß, Box mit Schiebedeckel,
  Box mit Steckdeckel und Schubladenbox mit Gehäuse. Außenmaße, Wand, Boden, Kantenradius und Spiel einstellbar.
- Alles entsteht aus normalen, editierbaren Grundformen und wird neben das vorhandene Modell gesetzt.

**Druck-Check**
- Größe, Volumen, Gewicht (Materialdichte einstellbar), Dreiecksanzahl.
- Warnungen: unter/über dem Druckbett, größer als der Bauraum, mehrere getrennte Teile, fehlerhafte Objekte.
- Überhänge farbig anzeigen (Winkel einstellbar), „Auf Bett legen & zentrieren“, Gesamtgröße in mm setzen.
- **Modell teilen** (✂): zu große Modelle waagerecht oder senkrecht in zwei Teile schneiden. Die gelbe Fläche
  zeigt den Schnitt. Optional mit Passstift-Löchern (Ø, Länge, Spiel einstellbar) und passenden Stiften.
  Beide Teile werden mit der Schnittfläche nach unten gelegt. Der Schnitt ist nicht-destruktiv (Gruppen) und
  mit Strg+Z rückgängig zu machen.

**Slicer · G-Code**
- Eingebauter Slicer für FDM-Drucker, läuft im Hintergrund (Web Worker). Ergebnis: Marlin-G-Code (`.gcode`).
- Druckerprofile: Creality Ender-3 S1 Pro (220 × 220 × 270 mm, Start-/End-G-Code wie in Cura) und
  „Eigener Drucker (Marlin)“ (Bettgröße aus den Einstellungen).
- Materialien PLA, PETG, ABS, TPU mit passenden Temperaturen, Lüfter und Dichte.
- Einstellbar: Schichthöhe, Wände, Boden-/Deckschichten, Füllung (Gitter, Linien, Dreiecke), Haftung
  (Skirt, Brim oder keine), Temperaturen, Geschwindigkeiten, Rückzug, Mindestschichtzeit.
- **Stützen**: „Nur vom Bett“ oder „Überall“, ab einstellbarem Überhangwinkel, mit Dichte sowie Abstand
  oben (Z) und seitlich (XY), damit sie sich lösen lassen. Ohne Stützen warnt der Slicer bei größeren Überhängen.
- **Vasenmodus**: nach dem Boden eine einzige Außenwand, Z steigt stetig (Spirale, keine Naht).
- **Glätten** (Ironing): oberste Flächen werden mit wenig Material langsam nachgefahren.
- **Kosten**: Filament (€/kg) und Strom (Leistung in W, €/kWh, inkl. 5 min Aufheizen).
- Ergebnis: geschätzte Druckzeit, Filament in m und g, Kosten, Schichtvorschau mit Schieberegler und Farben je Linientyp.
- **An Drucker senden**: G-Code direkt an OctoPrint oder Klipper (Moonraker, z. B. Mainsail/Fluidd) hochladen.
  Der Druck startet nur, wenn „Druck sofort starten“ angehakt ist. Siehe „Sicherheit“.
- Grenzen: Stützen sind einfache Linienstützen (keine Baumstützen, keine Stütz-Interface-Schichten).
  Der Vasenmodus druckt je Schicht nur den größten Bereich. Bereiche schmaler als eine Linienbreite werden
  nicht gedruckt (es erscheint eine Warnung), keine variable Linienbreite. Die Druckzeit enthält kein Aufheizen
  und kann vom Drucker abweichen. Vor wichtigen Drucken einen kleinen Testdruck machen.

**Import/Export**
- STL-Export binär: gesamtes Modell oder jedes Teil einzeln. Dazu ein PNG-Vorschaubild.
- STL-Import (binär/ASCII). Wasserdichte Netze lassen sich mit den Grundformen kombinieren, z. B. um ein
  Loch hineinzuschneiden.
- 8 Offline-Vorlagen (Stifthalter, Handyständer, Vase, Zahnrad, Schlüsselanhänger, M8-Mutter, Box mit Deckel, Kabelclip).

## Aufbau

| Pfad | Inhalt |
|---|---|
| `shared/scene.ts` | Szenenmodell (Zod-Schema) und Validierung/Reparatur. Wird von Server und Browser genutzt |
| `shared/printer.ts` | Drucker-Verbindung: Adress- und Dateinamenprüfung (Server und Browser) |
| `server/` | API (`/api/generate`, `/api/health`, `/api/printer/*`), Claude-Anbindung mit Structured Outputs, Systemprompt, Drucker-Upload (`printer.ts`), Produktionsserver |
| `desktop/` | Desktop-App (Electron): Hauptprozess mit Fenster, Menü und verschlüsselter Schlüsselablage, Preload-Brücke |
| `build/` | App-Symbol (`icon.svg` als Quelle, `icon.png` für den Installer) |
| `src/geometry/` | CSG mit [Manifold](https://github.com/elalish/manifold) (garantiert wasserdichte Netze), Gewinde (`thread.ts`), Schnitt/Passstifte (`cut.ts`), Transformationen, STL lesen/schreiben |
| `src/generators/` | Generatoren für Schrauben/Muttern (`threads.ts`) und Aufbewahrungsboxen (`boxes.ts`) |
| `src/editor/` | Zustand mit Undo/Redo, Editor-Operationen, Three.js-Ansicht, Panels, Schnitt/Messen/Teilen (`viewTools.ts`), Drucker-Dialoge (`printerPanel.ts`) |
| `src/slicer/` | Slicer: Schichten, Wände, Füllung, Stützen, Vasenmodus, Glätten (`slice.ts`), G-Code und Zeitschätzung (`gcode.ts`), Kosten (`cost.ts`), Drucker-/Materialprofile (`settings.ts`), Web Worker |
| `src/templates.ts` | Offline-Vorlagen |
| `test/` | Vitest-Tests für Geometrie, STL, Szenenvalidierung, Editor-Operationen, Slicer/G-Code, Profi-Funktionen (`features.test.ts`), Drucker-Upload, Server und API |

Konventionen: Millimeter, Z nach oben, Druckbett bei z = 0. Rotation in Grad, erst um X, dann Y, dann Z
(wie OpenSCAD).

## Prüfen

```bash
npm test          # Vitest
npm run typecheck # TypeScript
npm run build     # Typecheck + Produktions-Build
```

## Sicherheit

- Der Server lauscht nur auf `localhost`.
- `/api/generate` akzeptiert nur JSON von derselben Herkunft. So können fremde Webseiten den lokalen
  Server nicht auf deine Kosten aufrufen.
- Eingaben (Text, Bild, Szene) und KI-Ausgaben werden mit Schemas validiert. Unplausible Werte wie negative
  Maße, ungültige Eltern oder Zyklen werden repariert.
- **An Drucker senden:** Der Server verbindet sich nur mit Adressen im lokalen Netz (private, Loopback- und
  Link-Local-Adressen, auch nach DNS-Auflösung geprüft). Er nutzt feste Pfade je Druckersoftware und folgt
  keinen Weiterleitungen. HTTPS-Zertifikate werden geprüft; bei selbstsignierten Zertifikaten im Heimnetz `http://`
  verwenden.
- Der API-Schlüssel des Druckers wird in der Desktop-App verschlüsselt gespeichert (`printer-key.bin`, wie der
  Claude-Schlüssel). Im Browser bleibt er nur bis zum Schließen der Seite im Speicher. Nur Art und Adresse des
  Druckers stehen in den Einstellungen.
