# PicPocket Sync — műszaki terv

**Állapot:** tervezési dokumentum  
**Cél:** a PicPocket felhőben kezelt katalógusának és az egyetlen elsődleges helyi eredeti archívumnak az összehangolása.  
**Fontos:** ez a dokumentum terv. Nem módosítja az alkalmazás működését, adatbázisát vagy telepített szolgáltatásait.

## 1. Alapelvek és rögzített döntések

- A PicPocket felhőbeli katalógusa az elsődleges adatforrás.
- A felhasználó mobilról vagy számítógépről tölthet fel JPG-fotókat.
- Az R2 az eredeti JPG-t átmenetileg tárolja; a bélyegkép és az előnézeti kép a felhőben marad.
- A Windows Sync alkalmazás kézi indítású, nem fut folyamatosan a háttérben.
- Egyetlen elsődleges helyi archívum van. A NAS-ra ettől függetlenül készül külön mentés.
- A helyi mappastruktúra: év / hónap / nap.
- Minden eredeti JPG mellett azonos alapnevű JSON sidecar tárolja a PicPocket-metaadatokat.
- A szinkronizálás egyirányú: felhő → PC. A helyi JSON kézi módosítása nem kerül vissza a PicPocketbe.
- Az eredeti R2-objektum csak akkor törölhető, ha a Sync letöltötte, a végleges helyére írta és SHA-256 alapján ellenőrizte.
- A PicPocketben lomtárba helyezett kép a következő szinkronizáláskor a PC helyi lomtárába kerül.
- A helyi lomtár nem ürül automatikusan. Kézzel üríthető.
- A helyi lomtárból a fotó visszatölthető a PicPocketbe, a hozzá tartozó metaadatokkal együtt.
- A helyi fájl törlése vagy hiánya önmagában soha nem törölhet felhőbeli adatot.

## 2. Rendszerkép

### Felhő

- **Astro webalkalmazás:** a katalógus és a fotók kezelése.
- **Cloudflare Worker / Hono API:** hitelesítés, szinkronizációs API, státuszkezelés.
- **D1:** fotó-, kollekció-, címke- és szinkronizációs metaadatok.
- **R2:** eredeti JPG ideiglenesen, thumbnail és preview tartósan.

### Helyi Windows-gép

- **PicPocket Sync:** önálló Windows-asztali alkalmazás.
- **Helyi archívum:** eredeti JPG-k és JSON sidecarok.
- **Helyi állapotadatbázis:** letöltési állapot, eszközazonosító, utolsó szinkronizálási kurzor, ellenőrzési eredmények.
- **Helyi Lomtár:** a felhőből lomtárba helyezett fotók visszaállítható példányai.

### NAS

A NAS nem része a PicPocket Sync protokollnak. A PC-n lévő teljes archívumról külön mentés készül. A NAS-mentés feladata a második példány biztosítása, nem a felhőbeli szinkronizálás visszaigazolása.

## 3. Helyi könyvtárszerkezet

Javasolt célmappa:

```text
PicPocket/
├── Fotók/
│   └── 2026/
│       └── 11/
│           └── 13/
│               ├── IMG_1234.jpg
│               └── IMG_1234.json
├── Lomtár/
│   └── 2026/
│       └── 11/
│           └── 13/
│               ├── IMG_1234.jpg
│               └── IMG_1234.json
└── .picpocket/
    ├── sync-state.db
    └── device.json
```

A dátumkönyvtár alapja a fotó készítési dátuma (EXIF DateTimeOriginal), ha az értelmezhető. Ennek hiányában a feltöltés dátuma. A dátumot a PicPocket által tárolt normalizált értékből kell venni, nem a fájl módosítási idejéből.

A fájlnév alapértelmezés szerint az eredeti fájlnév. Ütközés esetén a stabil fotóazonosítóval kell egyértelművé tenni a nevet, például `IMG_1234--<photo-id>.jpg`. A JSON sidecar neve mindig a JPG alapnevét követi.

A `.picpocket` mappa technikai állapotot tartalmaz; nem része a felhasználói metaadatoknak. A Sync ne írjon felül meglévő fájlt, amíg nem ellenőrizte, hogy az ugyanahhoz a PicPocket-fotóhoz tartozik-e.

## 4. JSON sidecar formátum

A sidecar a PicPocketben tárolt, exportálható metaadatok pillanatképe. Nem önálló adatforrás, és a helyi módosítások nem szinkronizálódnak vissza.

Javasolt első verziós példa:

```json
{
  "schemaVersion": 1,
  "photo": {
    "id": "stable-photo-id",
    "originalFilename": "IMG_1234.jpg",
    "mimeType": "image/jpeg",
    "fileSize": 4821930,
    "sha256": "lowercase-hex-sha256",
    "width": 6000,
    "height": 4000,
    "uploadedAt": "2026-11-13T08:15:00Z",
    "takenAt": "2026-11-12T14:32:10"
  },
  "metadata": {
    "title": "",
    "description": "",
    "rating": 4,
    "flagStatus": "picked",
    "colorLabel": "green",
    "tags": [
      { "id": "tag-id", "name": "Dunakanyar", "source": "user" }
    ],
    "collections": [
      { "id": "collection-id", "title": "Vác", "folderId": null, "folderTitle": null }
    ]
  },
  "exif": {
    "cameraMake": "FUJIFILM",
    "cameraModel": "X-E4",
    "lensModel": "XF23mmF1.4 R",
    "focalLength": 23,
    "aperture": 2.8,
    "shutterSpeed": 0.004,
    "iso": 400,
    "width": 6000,
    "height": 4000
  },
  "sync": {
    "metadataRevision": 12,
    "exportedAt": "2026-11-13T08:20:00Z"
  }
}
```

A példa szemléltető, nem a jelenlegi adatbázis mezőinek szó szerinti leképezése. A végleges szerződésben:
- legyen stabil fotó-, kollekció- és címkeazonosító;
- legyen verziózott séma;
- a kollekció-hozzárendelések az aktuális közvetlen tagságot tükrözzék;
- a rendszerjellegű kollekciók (például Beérkezett) is egyértelműen azonosíthatók legyenek;
- a felhasználói és AI által létrehozott címkék/mezők különüljenek el;
- csak olyan mező kerüljön bele, amelynek helyi megőrzése indokolt;
- az EXIF GPS és más érzékeny adatok helyi archívumba exportálhatók, de webes nyilvános megjelenítésük ettől függetlenül tiltott maradjon.

A JSON-t UTF-8 kódolással, stabil mezőnevekkel és determinisztikus szerializálással kell előállítani. A sidecar saját verziója és a metaadat-revízió külön fogalom: az előbbi a formátumot, az utóbbi a fotó adatainak változását jelöli.

## 5. Metaadat-változások követése

A jelenlegi D1-modellben a fotó metaadatai több táblában vannak (például `photos`, `photo_tags`, `collection_photo_assignments`), és a fotórekordon nincs általános, megbízható metaadat-revízió. A kollekciók neve és mappája is változhat a fotó módosítása nélkül.

Ezért a Sync nem támaszkodhat kizárólag a fotó `updated_at` mezőjére vagy a feltöltési dátumra.

Javasolt megoldás:
1. D1-ben legyen monoton növekvő globális változásazonosító (change sequence), és egy változásnapló.
2. Minden releváns művelet naplózza az érintett fotó azonosítóját és a változás típusát: fotó metaadata, címke-hozzárendelés, kollekció-hozzárendelés, kollekció átnevezése/mappaváltása, lomtárba helyezés, visszaállítás.
3. A Sync kurzorral, lapozva kérje le a változásokat.
4. Ha egy kollekció neve változik, a benne érintett fotók JSON-fájljainak frissítési igénye is keletkezzen, vagy a sidecar a kollekciók stabil azonosítója mellett a legfrissebb neveket egy következő export során kapja meg.
5. A változásnapló megőrzési idejének lejárta vagy kurzorvesztés esetén teljes metaadat-újraellenőrzést kell indítani, az eredeti JPG-k felesleges újraletöltése nélkül.

A változásnapló és a Sync kurzor legyen tranzakcióbiztos és ismételt lekéréseknél idempotens.

## 6. Eszköz-hitelesítés

A Sync ne használja a webes admin jelszót, és ne tároljon böngészős munkamenet-cookie-t.

Javasolt:
- első párosítás a felhasználó által már hitelesített PicPocket webes felületen generált, egyszer használatos párosító kóddal;
- külön eszközrekord D1-ben (eszközazonosító, név, létrehozás, utolsó használat, visszavonás);
- a párosítás után hosszú, véletlen, visszavonható eszköztoken;
- a token csak a Windows Credential Managerben tárolható, ne sima JSON-fájlban;
- token visszavonható a PicPocket admin felületéről;
- minden Sync API-végpont ellenőrizze a token jogosultságát, és csak a saját felhasználó archívumához adjon hozzáférést;
- letöltési URL vagy engedély legyen rövid élettartamú; R2 hozzáférési kulcs nem kerülhet a kliensbe.

A token egyszeri megjelenítésű legyen. Naplóba, hibajelentésbe vagy JSON sidecarba soha ne kerüljön.

## 7. Javasolt API-szerződés

A pontos útvonalak később véglegesíthetők. A logikai műveletek:

| Művelet | Funkció |
|---|---|
| Eszköz párosítása | Egyszer használatos kóddal eszközregisztráció |
| Eszköz állapot | Token és eszköz érvényességének ellenőrzése |
| Változások listája | Lapozható változáslista kurzor alapján |
| Fotó metaadata | Egy fotó teljes, aktuális sidecar-adatának lekérése |
| Eredeti letöltése | Csak akkor, ha az eredeti még R2-ben van |
| Letöltés visszaigazolása | Photo ID + SHA-256 + méret + eszközazonosító |
| Metaadat-visszaigazolás | A sidecar adott revíziójának helyi mentése |
| Lomtárból visszaállítás feltöltése | Helyi eredeti és metaadatok újbóli feltöltése |
| Eszköz visszavonása | Egy elveszett vagy lecserélt gép hozzáférésének megszüntetése |

A változáslista ne tartalmazzon nagy képfájlokat. A metaadat és a fájlletöltés külön kérés legyen. Minden listázás lapozott, méretkorlátos és folytatható legyen.

## 8. Szinkronizálási folyamat

### 8.1 Indítás és előellenőrzés

1. A felhasználó kézzel elindítja a Sync alkalmazást.
2. A program ellenőrzi a célmappa elérhetőségét és írhatóságát, a szabad lemezterületet, a hálózatot és az eszköztoken érvényességét.
3. Lekéri a szerveroldali változásokat az utolsó mentett kurzortól.
4. Megjeleníti az összefoglalót: új eredetik, metaadatfrissítések, lomtárba kerülő fotók, esetleges hibák.

### 8.2 Új eredeti letöltése

1. A kliens ideiglenes fájlba tölt (`.part`).
2. Letöltés közben vagy után kiszámítja a SHA-256 hash-t.
3. Ellenőrzi a hash-t és a fájlméretet a szerver által közölt értékekkel.
4. Ellenőrzi, hogy a fájl JPEG-ként olvasható.
5. A fájlt atomikusan a végleges helyére nevezi át.
6. A sidecar JSON-t ideiglenes fájlba írja, ellenőrzi, majd atomikusan a végleges helyére teszi.
7. Csak azután küld sikeres visszaigazolást, hogy mindkét fájl tartósan a végleges helyén van.

Az eredeti R2-objektum törlése csak a szerveroldali visszaigazolás után kezdődhet. A törlés nem történhet meg pusztán a letöltés HTTP-sikeressége alapján.

### 8.3 R2-eredeti törlésének biztonságos állapotgépe

Javasolt állapotok:
- `cloud_pending`: az eredeti az R2-ben van, helyi ellenőrzés még nincs.
- `local_verified`: a kliens igazolta a végleges helyen lévő, hash-egyező fájlt.
- `delete_pending`: a szerver megkezdte az R2-objektum törlését.
- `cloud_deleted`: az R2-eredeti törlése sikeres; a helyi eredeti az elsődleges példány.

A folyamat legyen idempotens és helyreállítható. Ha az R2 törlése hibázik, a rekord maradjon újrapróbálható állapotban. Ha a kliens visszaigazolása elveszik, a következő szinkronizálás ugyanazzal a photo ID-val és hash-sel biztonságosan ismételhesse meg.

### 8.4 Metaadat-frissítés

Ha csak a metaadat változott:
- a Sync lekéri az aktuális sidecar-t;
- összeveti a szerver `metadataRevision` értékét a helyi állapottal;
- új JSON-t ír ideiglenes fájlba, majd atomikusan lecseréli a korábbit;
- az eredeti JPG-t nem tölti le újra.

A Sync a helyi JSON-t a PicPocketből származó verzióra cseréli. A helyi kézi szerkesztés nem kerül vissza a felhőbe; a felületen ezt egyértelműen jelezni kell.

## 9. Lomtár és visszaállítás

### Felhő → helyi lomtár

- A PicPocketben lomtárba helyezett fotó törlési eseményként megjelenik a változásnaplóban.
- A következő kézi szinkronizáláskor a Sync a JPG-t és a JSON-t együtt áthelyezi a helyi `Lomtár` megfelelő dátumkönyvtárába.
- A művelet fájlrendszeren belüli átnevezéssel/mozgatással történjen, ha lehetséges.
- A helyi lomtárból semmi nem törlődik automatikusan.
- A PicPocket felhőbeli végleges lomtárürítése nem ürítheti ki a helyi lomtárat.

### Helyi lomtár → felhő visszaállítás

- A felhasználó a Sync felületén kiválasztja a helyi lomtár egyik elemét és a „Visszatöltés a PicPocketbe” műveletet.
- A program újra feltölti az eredeti JPG-t és a sidecar metaadatait.
- A szerver ellenőrzi a SHA-256 értéket és a stabil fotóazonosítót.
- Ha a fotó rekordja még létezik a felhőbeli lomtárban, ugyanazt a rekordot kell visszaállítani, nem új duplikátumot létrehozni.
- Ha a felhőbeli rekordot véglegesen törölték, a szerver a régi azonosítóval vagy egy dokumentált újraimport-folyamattal hozza létre. Az eredeti azonosító megőrzése előnyös a hivatkozások és helyi állapot miatt.
- A kollekciók és címkék visszaállítása csak akkor lehetséges teljesen, ha a sidecarban szerepelnek a szükséges azonosítók és nevek. Ha egy kollekció már nem létezik, a fotó kerüljön a Beérkezett rendszerkollekcióba, és a felhasználó kapjon visszajelzést.
- Sikeres visszatöltés után a helyi fájlok az archívumba kerülnek vissza; a helyi lomtárban ne maradjon második, aktív példánynak látszó példány.

## 10. Végleges törlés és adatvédelem

A felhőbeli lomtár végleges ürítése nem törölheti automatikusan a helyi példányt. A helyi lomtár ürítése külön, kézi művelet. A két művelet egymástól független.

A Sync ne töröljön helyi aktív fájlt azért, mert:
- a szerver nem érhető el;
- a változáslista hiányos vagy kurzorhiba történt;
- egy fotó nem szerepel egy lapozott válaszban;
- a helyi fájl hash-e eltér;
- a felhőben a rekord véglegesen törlődött.

Eltérő helyi hash esetén a program ne írja felül automatikusan az eredeti fájlt. Jelölje konfliktusnak, őrizze meg a fájlt, és kérjen felhasználói döntést.

## 11. Windows Sync alkalmazás — első verzió

Javasolt technológiai irány: natív Windows asztali alkalmazás, például C#/.NET és WPF. Ez közvetlen fájlrendszer-hozzáférést, Windows Credential Managert és egyszerű telepíthetőséget ad. A konkrét technológia a megvalósítás megkezdése előtt véglegesítendő.

Fő nézet:
- Kapcsolat állapota és párosított eszköz neve.
- Archívum gyökérmappája.
- Utolsó sikeres szinkronizálás ideje.
- „Szinkronizálás indítása” gomb.
- Előzetes változásösszesítő.
- Folyamatjelző és aktuális művelet.
- Újonnan letöltött, frissített, lomtárba helyezett és hibás fotók száma.
- „Lomtár megnyitása” és kézi „Lomtár ürítése”.
- Helyi lomtárból kiválasztott fotó „Visszatöltése a PicPocketbe” művelet.
- Eszköz leválasztása / token visszavonásának kezdeményezése.

A program ne induljon el automatikus Windows-bejelentkezéskor, ne fusson szolgáltatásként, és ne végezzen ütemezett szinkronizálást az első verzióban.

## 12. D1-adatmodell bővítése

A pontos migrációt a megvalósításkor kell kialakítani, de várhatóan szükséges:

- `photos`:
  - eredeti tárolási státusz;
  - metadata revision / utolsó metaadatváltozás;
  - helyi ellenőrzés ideje és hash-e;
  - R2-törlési állapot és hiba/újrapróbálási adatok.
- `sync_devices`:
  - eszközazonosító, név, token hash, létrehozás, utolsó használat, visszavonás.
- `sync_changes`:
  - monoton változásazonosító, érintett objektum/fotó, eseménytípus, időpont.
- opcionális `sync_receipts`:
  - idempotens letöltési visszaigazolások, hash, méret, eszköz, időpont.

A nyers eszköztoken soha nem tárolható D1-ben; csak annak kriptográfiai hash-e. A helyi fájlútvonalat nem kell a szerverre menteni.

A jelenlegi API-ban a fotórekord többek között `object_key`, `thumbnail_object_key`, `sha256`, `file_size`, `exif_json`, `rating`, `flag_status` és `color_label` mezőket használ; a címkék és kollekció-hozzárendelések külön táblákban vannak. A Sync-terv ezeket a meglévő adatokat exportálja, nem hoz létre párhuzamos, kézzel szerkeszthető felhőbeli metaadatforrást.

## 13. Hibakezelés és helyreállítás

- **Hálózati hiba:** az aktuális elem félbemarad; a `.part` fájl biztonságosan törölhető vagy folytatható, de végleges fájlként nem kezelhető.
- **Kevés tárhely:** a szinkronizálás álljon meg még letöltés előtt, és jelezze a szükséges szabad helyet.
- **Hash-eltérés:** ne küldjön sikeres visszaigazolást; a hibás ideiglenes fájlt karanténba helyezheti vagy törölheti.
- **R2-törlési hiba:** a helyi fájl maradjon meg, a szerver törlési feladata legyen újrapróbálható.
- **Kliens összeomlás:** a következő indítás a helyi állapotadatbázis és a szerver állapota alapján folytasson.
- **Kurzorvesztés:** teljes metaadat-újraellenőrzés, de a helyi eredetiket ne töltse le újra, ha a hash egyezik.
- **Helyi fájl hiánya:** jelezze a hiányt; ne kérje automatikusan az R2-ből törölt eredeti pótlását, hanem külön helyreállítási lehetőséget kínáljon.
- **Helyi fájl módosult:** konfliktusjelzés és felhasználói döntés; automatikus felülírás tilos.

## 14. Megvalósítási sorrend

1. **Adatmodell és állapotgép:** R2-eredeti státuszok, metaadat-revízió, változásnapló, eszközregisztráció.
2. **Sync API:** párosítás, változáslista, metaadat-export, eredeti letöltés, ellenőrzött visszaigazolás.
3. **JSON sidecar szerződés:** séma, mezőleképezés, verziózás, tesztpéldányok.
4. **Windows kliens alapok:** párosítás, célmappa, helyi állapotadatbázis, kézi indítás.
5. **Biztonságos letöltés:** ideiglenes fájl, SHA-256, atomikus mentés, visszaigazolás és R2-törlés.
6. **Metaadat-frissítés:** csak JSON frissítése, eredeti JPG újraletöltése nélkül.
7. **Lomtár és visszatöltés:** felhőbeli törlés leképezése, helyi lomtár, visszaállítás.
8. **Helyreállítási és hibatesztek:** megszakítás, ismételt kérés, hash-hiba, R2-hiba, kevés tárhely, duplikáció.
9. **NAS-mentés dokumentálása:** külön, a Sync-től független mentési eljárás.

## 15. Elfogadási feltételek

Az első kiadás akkor tekinthető használhatónak, ha:
- új fotót kézzel indított Sync letölt, és a JPG hash-e egyezik a felhőben rögzített értékkel;
- az R2-eredeti csak a sikeres helyi mentés-visszaigazolás után törlődik;
- a JPG és JSON együtt, dátum szerinti mappába kerül;
- egy értékelés-, címke- vagy kollekcióváltozás csak a JSON-t frissíti;
- a PicPocket lomtárába helyezett fotó a PC helyi lomtárába kerül;
- egyik lomtár ürítése sem üríti automatikusan a másikat;
- a helyi lomtárból visszatöltött fotó duplikáció nélkül visszaállítható;
- egy megszakított vagy megismételt szinkron nem hoz létre hibás vagy duplikált fájlokat;
- a helyi fájlok törlése vagy módosítása nem okoz felhőbeli törlést;
- a NAS-mentés ettől a folyamattól független marad.

## 16. Nyitott döntések a megvalósítás előtt

1. A fotók dátum szerinti mappázásánál az EXIF készítési dátum legyen-e az elsődleges, és hiányában a feltöltési dátum? A terv ezt javasolja.
2. Mi legyen az ütköző eredeti fájlnevek szabálya? A terv a stabil PicPocket ID hozzáfűzését javasolja.
3. A helyi lomtár ürítésekor legyen-e második megerősítés és visszajelzés a felszabaduló tárhelyről? Javasolt.
4. A Sync alkalmazás konkrét Windows UI-technológiája (WPF/.NET vagy más) a fejlesztés kezdetén véglegesítendő.
5. A visszatöltés pontos viselkedését a felhőbeli végleges törlés után külön tesztelni kell, hogy a fotóazonosító, kollekciók és címkék ne vesszenek el.

---

**Tervezési megjegyzés:** a jelenlegi PicPocket-kód és adatbázis nem tartalmazza még a teljes Sync-folyamatot. A fenti adatbázis-mezők, végpontok, változásnapló és Windows kliens fejlesztendő elemek, nem meglévő funkciók.


## 17. Tárolási hely jelzése a PicPocket felületén

Minden fotónál látható legyen, hogy az eredeti JPG online vagy helyben érhető-e el. A jelzés ne csak a Sync alkalmazásban, hanem a PicPocket webes felületén is jelenjen meg.

- **Galéria:** kisméretű státuszjelzés minden fotó bélyegképén.
- **Részletes nézet:** szöveges, pontosabb tárolási állapot.
- **Szűrés:** külön „Online” és „Helyben” szűrési lehetőség.

A státuszok megjelenítése:
- `cloud_pending`: **Online**.
- `local_verified`: **Helyben**.
- `delete_pending`: **Helyi – felhő törlése folyamatban**.
- `cloud_deleted`: **Helyben**.

A „Helyben” azt jelenti, hogy a Sync által kezelt elsődleges PC-archívumban van SHA-256 alapján ellenőrzött eredeti. Nem jelenti azt, hogy NAS-mentés is rendelkezésre áll. Ezt a részletes nézetben külön jelezni kell.

A tárolási hely a fotó életciklusától független tulajdonság: a lomtárba helyezés önmagában nem változtatja meg az online/helyi státuszt.
