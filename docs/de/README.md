# ioBroker.ts-presence (Deutsch)

Zeigt an, wer auf einem oder mehreren TeamSpeak-Servern online ist, in welchem Kanal, und ob jemand idle,
abwesend oder stumm geschaltet ist. Bekannte Personen bekommen einen Namen (Alias) und eigene Datenpunkte,
egal auf welchem Server sie gerade sind.

Die Daten kommen aus dem öffentlichen Viewer von [TSViewer.com](https://www.tsviewer.com). Ein ServerQuery-Zugang
ist nicht nötig, der Server muss aber bei TSViewer eingetragen sein. TSViewer aktualisiert höchstens einmal pro
Minute, deshalb fragt der Adapter frühestens alle 60 Sekunden ab.

## Einrichtung
1. **Server:** je Zeile Aktiv, Name und TSViewer-ID (die Zahl hinter `ID=` im TSViewer-Link).
2. **Personen:** Name (Alias), dazu eine oder mehrere UIDs (mit Komma getrennt) und/oder der Anfang des Nicknames.
   Unten auf der Einstellungsseite steht, wer gerade online ist, samt UID zum Kopieren.
3. **Optionen:** Abfrageintervall (60–3600 s), Idle ab (Standard 5 min), Abwesend ab (Standard 30 min),
   Objekt je Client (aus = nur Personen, Listen und HTML).

## Farben / Status
| Status | Farbe | Bedeutung |
|---|---|---|
| active | grün | aktiv |
| idle | gelb | länger als „Idle ab“ untätig |
| microphone off | orange | Mikrofon aus |
| speakers off | rot | Lautsprecher aus |
| away | grau | Abwesend-Flag oder länger als „Abwesend ab“ untätig |

Hinter dem Namen stehen die Idle-Minuten in Klammern, ab 100 Minuten in Stunden.

## VIS
- **TSViewer-eigener Viewer:** Den Einbindungscode, den TSViewer für Webseiten anbietet, in ein HTML-Widget setzen,
  oder `servers.<sID>.viewerUrl` in einem iframe-Widget anzeigen.
- **Farbige Namensliste:** `persons.html` oder `servers.<sID>.html` an ein HTML-Widget binden (vis, vis-2, jarvis).
- **Eigene Darstellung:** `persons.onlineList` bzw. `servers.<sID>.clientList` (JSON) mit Tabellen- oder Listen-Widgets.

## Hinweis
Unabhängiges Open-Source-Projekt, nicht verbunden mit TeamSpeak Systems GmbH oder TSViewer.com. Der Adapter liest
das Viewer-Skript, das TSViewer zum Einbinden in Webseiten anbietet. Das ist keine offizielle Schnittstelle und
kann sich jederzeit ändern.
