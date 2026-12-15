# ioBroker.ts-presence (Deutsch)

Zeigt an, wer auf einem oder mehreren TeamSpeak-Servern online ist, in welchem Kanal, und ob jemand idle,
abwesend oder stumm geschaltet ist. Bekannte Personen bekommen einen Namen (Alias) und eigene Datenpunkte,
egal auf welchem Server sie gerade sind.

Die Daten kommen aus dem öffentlichen Viewer von [TSViewer.com](https://www.tsviewer.com). Ein ServerQuery-Zugang
ist nicht nötig, der Server muss aber bei TSViewer eingetragen sein. TSViewer aktualisiert höchstens einmal pro
Minute, deshalb fragt der Adapter frühestens alle 60 Sekunden ab.

## Einrichtung
1. **Server:** je Zeile Aktiv, Name und TSViewer-ID. Die ID steht in der Adresse der Server-Seite auf tsviewer.com hinter `ID=`. Alternativ das Suchfeld über der Tabelle nutzen (Name oder IP, dann „Bei TSViewer suchen“).
2. **Personen:** Name (Alias), dazu eine oder mehrere UIDs (mit Komma getrennt) und/oder der Anfang des Nicknames.
   Unten auf der Einstellungsseite steht, wer gerade online ist, samt UID zum Kopieren.
   Einfacher: Einen Namen in `servers.<sID>.clients.<uid>.alias` schreiben. Der Adapter legt die Person dann selbst an
   bzw. ergänzt sie und startet neu. Leer schreiben entfernt die Zuordnung.
3. **Optionen:** Abfrageintervall (60–3600 s), Idle ab (Standard 5 min), Abwesend ab (Standard 30 min),
   Objekt je Client (aus = nur Personen, Listen und HTML).

## Anzeige-Filter
- **Nach Kanal gruppieren:** Server-Liste mit einer Überschrift je besetztem Kanal.
- **Abwesende / lange inaktive ausblenden.**
- **Nur Kanäle mit** / **Kanäle ausblenden mit:** Teile des Kanalpfads, mit Komma getrennt, z. B. `Dota, Lobby` bzw. `AFK`.

Filter wirken nur auf die HTML-Listen. JSON und Objekte enthalten immer alles. Ein Client ist immer in genau einem
Kanal. Ist eine Person doppelt verbunden, zählt die aktivste Verbindung (`sessions` in `persons.onlineList`).
`servers.<sID>.channels` listet alle besetzten Kanäle mit Namen (JSON).

## Log
- **info:** beobachtete Server und Personen beim Start, erster Datenabruf je Server, Person online/offline.
- **debug:** je Runde jeder Client mit Kanal, Status und Idle-Zeit, Zusammenfassung der Runde.

## Farben / Status
| Status | Farbe | Bedeutung |
|---|---|---|
| active | grün | aktiv |
| idle | gelb | länger als „Idle ab“ untätig |
| microphone off | orange | Mikrofon aus |
| speakers off | rot | Lautsprecher aus |
| away | grau | Abwesend-Flag oder länger als „Abwesend ab“ untätig |

Hinter dem Namen stehen die Idle-Minuten in Klammern, ab 100 Minuten in Stunden.

## Wenn TSViewer nicht erreichbar ist
Die letzten Daten gelten noch 5 Minuten (bzw. 3 Abfrageintervalle, falls das länger ist). Danach stehen alle Personen
auf offline und die Client-Listen sind leer, bis wieder Daten kommen. `lastSeen` bleibt beim letzten Datenempfang stehen.

## VIS
- **Banner (VIS 1, am einfachsten):** Der Adapter bringt das Widget **TeamSpeak Presence Banner** mit (Widget-Set `ts-presence`).
  Auf die Seite ziehen, rechts unter „Banner“ in der Liste Server oder Person samt Größe wählen – fertig.
  In den Instanz-Einstellungen unter „Banner für VIS“ sind alle Banner als Bild mit ihrem Datenpunkt zu sehen.
  Personen-Banner gibt es, sobald die Person einmal online war. Das Bild lädt alle 60 s neu (einstellbar);
  Klick öffnet die TSViewer-Seite. Nach der Installation lädt VIS 1 das Widget-Set automatisch neu
  (ggf. Editor einmal neu laden).
- **TSViewer-eigener Viewer:** Den Einbindungscode, den TSViewer für Webseiten anbietet, in ein HTML-Widget setzen,
  oder `servers.<sID>.viewerUrl` in einem iframe-Widget anzeigen.
- **Farbige Namensliste:** `persons.html` oder `servers.<sID>.html` an ein HTML-Widget binden (vis, vis-2, jarvis).
- **Eigene Darstellung:** `persons.onlineList` bzw. `servers.<sID>.clientList` (JSON) mit Tabellen- oder Listen-Widgets.

## Hinweis
Unabhängiges Open-Source-Projekt, nicht verbunden mit TeamSpeak Systems GmbH oder TSViewer.com. Der Adapter liest
das Viewer-Skript, das TSViewer zum Einbinden in Webseiten anbietet. Das ist keine offizielle Schnittstelle und
kann sich jederzeit ändern.
