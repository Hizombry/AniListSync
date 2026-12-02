## ReadMe

Direkte Integration von **AniList** in die **AniWorld Webseite**: Gesehene Episoden werden
automatisch getrackt (Episoden **und** Filme), und Status, Fortschritt und Wertung lassen sich direkt auf AniWorld ändern.

Neu in 1.7.0: Angepasst an das **neue AniWorld-Design 2026** (neue URLs, neue Seitenstruktur,
Filme unter `staffel-0`, neue Suche über `/suche`). Das Erweiterungssymbol ist jetzt das AniWorld-Logo.
Außerdem ist eine Update-URL hinterlegt, damit installierte Versionen automatisch aktualisiert werden können.

---

### Einrichtung
1. Im Popup auf **„Token bekommen"** klicken und bei AniList einloggen.
2. Den Token **oder die komplette Adresse** aus der Adressleiste ins Popup einfügen und **Speichern** klicken
   (der Token wird sofort geprüft).
3. AniWorld ganz normal weiter nutzen.

### Unterstützte AniWorld-Seiten (neues Design)
- Anime-/Staffelübersicht: `https://aniworld.to/anime/<slug>` und `.../staffel-<n>`
- Episoden: `https://aniworld.to/anime/<slug>/staffel-<n>/episode-<m>`
- Filme: `https://aniworld.to/anime/<slug>/staffel-0` bzw. `.../staffel-0/episode-<m>`
- Alte Links mit `/anime/stream/...` werden weiterhin erkannt.

### Installation
Diese vorbereitete XPI-Datei ist **für Firefox** gedacht (ab Firefox 142). Du installierst die `.xpi` über
`about:addons` → Zahnrad-Menü → „Add-on aus Datei installieren".

> **Hinweis:** Die neu gebaute `.xpi` ist unsigniert. Für eine dauerhafte Installation muss sie wie bisher
> über AMO signiert werden (unlisted/self-distribution). Zum Testen reicht temporär auch
> `about:debugging` → „Temporäre Erweiterung laden".

Für Chrome/Edge ist weiterhin ein Manifest mit `background.service_worker` erforderlich; diese Firefox-Ausgabe ist dafür nicht vorgesehen.

### Updates
Die Erweiterung prüft automatisch diese Update-Datei:

```
https://cdn.jsdelivr.net/gh/Hizombry/AniListSync@master/updates.json
```

Manuell lässt sich die neueste Version jederzeit über das Popup („Update herunterladen") oder direkt über
`https://cdn.jsdelivr.net/gh/Hizombry/AniListSync@master/AniListSync.xpi` herunterladen.

