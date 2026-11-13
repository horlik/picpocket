# PicPocket Sync — D1 migrációs és változásnapló-terv

**Állapot:** tervezési specifikáció, nem végrehajtható migráció  
**Kapcsolódó dokumentumok:** [Sync adatmodell](./picpocket-sync-data-model.md), [API-feltárás](./picpocket-sync-api-contract.md), [Sidecar JSON v1](./picpocket-sidecar-v1.md)  
**Cél:** a jelenlegi D1-adatbázis fokozatos előkészítése a helyi eredeti archívumhoz, a Sync-hez és a későbbi EXIF-alapú térképes kereséshez.

Ez a dokumentum kizárólag a tervezést rögzíti. Nem hoz létre migrációs SQL-fájlt, nem módosít Worker-kódot, adatbázist vagy felhasználói felületet.

## 1. Kiinduló állapot és tervezési korlátok

A jelenlegi photos tábla már tartalmazza az eredeti R2-kulcsot, a fájl SHA-256 hash-ét és méretét, a normalizált fotóadatok egy részét, a nyers exif_json mezőt, valamint a kamera- és expozíciós adatokat.

A jelenlegi séma fontos tulajdonságai:

- photos.object_key jelenleg NOT NULL UNIQUE; ez nem kompatibilis azzal, hogy az eredeti R2-objektum a sikeres helyi ellenőrzés után törlődjön, miközben a fotórekord megmarad.
- A metaadatok több táblában vannak: photos, photo_tags, tags, collection_photo_assignments, collections, collection_folders.
- A jelenlegi API feltöltéskor elmenti a nyers EXIF JSON-t és a normalizált fényképezési adatokat.
- A jelenlegi readExif feldolgozás még nem olvassa ki a GPS-koordinátákat. A GPS-adatok strukturált mentéséhez az EXIF-feldolgozást is bővíteni kell majd.
- A jelenlegi API több metaadat-módosító műveletet külön D1-kérésekben hajt végre. A változásnapló csak akkor megbízható, ha az adatváltozás és a hozzá tartozó revízió/esemény közös tranzakciós egységben történik.

A terv a meglévő alkalmazásmodellből indul ki, amely jelenleg egyetlen owner tulajdonosi fiókot használ. A séma a user_id mezőket megtartja, hogy a későbbi bővítés ne igényeljen újabb adatmodell-cserét.

## 2. A migrációk javasolt sorrendje

A változtatásokat több, kiszámítható migrációra kell bontani. A migrációk számozása a tényleges aktuális migrációs könyvtár ellenőrzése után véglegesíthető.

| Lépés | Tartalom | Függőség |
|---|---|---|
| A | Eredeti fájl tárolási állapota, revízió, GPS-koordináták | nincs |
| B | Eszközregisztráció és változásnapló | A |
| C | Idempotens Sync-visszaigazolások | A, B |
| D | Indexek és konzisztencia-ellenőrzések | A–C |
| E | Meglévő EXIF-adatok GPS-visszanyerése | A és EXIF-parser bővítés |

A migrációk előtt kötelező mentést készíteni a D1-adatbázisról, és staging környezetben ellenőrizni az átalakítást. A photos táblát érintő oszlop-átalakításnál a meglévő rekordok és idegen kulcsok megőrzését külön tesztelni kell.

## 3. A lépés — photos bővítése

### 3.1 Eredeti fájl tárolási állapota

Javasolt új mezők:

| Mező | Típus | Alapérték | Jelentés |
|---|---|---|---|
| original_storage_status | TEXT | cloud_pending | Az eredeti JPG tárolási állapota |
| metadata_revision | INTEGER | 1 | Sidecar-metaadat revízió |
| local_verified_at | TEXT NULL | NULL | A helyi hash-ellenőrzés ideje |
| local_verified_sha256 | TEXT NULL | NULL | A helyben ellenőrzött hash |
| original_deleted_at | TEXT NULL | NULL | Az R2-eredeti törlésének ideje |
| original_delete_error | TEXT NULL | NULL | Utolsó, titokmentes törlési hiba |

Az original_storage_status megengedett értékei:

- cloud_pending: az eredeti az R2-ben van, helyi példány még nincs visszaigazolva;
- local_verified: a kliens végleges helyre írta az eredetit, és a hash egyezik;
- delete_pending: a helyi példány ellenőrzött, az R2-törlés még folyamatban van;
- cloud_deleted: az R2-eredeti törölve, a helyi archívum az elsődleges.

Az újonnan feltöltött és a migrációkor már meglévő fotók kezdőállapota cloud_pending. A migráció nem feltételezheti, hogy létezik helyi példány.

### 3.2 object_key nullable-vé alakítása

Az R2-eredeti törlése után a fotó D1-rekordjának és a thumbnail/preview objektumoknak meg kell maradniuk. Ezért az eredeti object_key mezőnek NULL értéket kell engednie.

A SQLite/D1 oszlop-átalakítás pontos módszerét a migráció készítésekor kell validálni. Ha a táblát újra kell építeni:

1. minden meglévő photos mezőt és indexet leltárba kell venni;
2. az új táblát az összes jelenlegi constrainttel és idegen kulccsal kell létrehozni, az object_key kivételével nullable-ként;
3. az adatokat változtatás nélkül át kell másolni;
4. a kapcsolódó indexeket újra létre kell hozni;
5. ellenőrizni kell a rekorddarabszámot, a hash-eket, a kulcsokat és a kapcsolódó táblák idegen kulcsait.

Nem szabad az object_key mezőt üres stringre állítani: a hiányzó R2-objektumot SQL NULL jelölje. Az egyediség a nem NULL objektumkulcsokra továbbra is érvényes legyen.

### 3.3 Metaadat-revízió

A metadata_revision fotónként monoton növekvő egész szám. Kezdőértéke a migrációkor 1.

Növelni kell minden olyan műveletkor, amely a Sidecar v1 tartalmát megváltoztatja:
- cím, leírás, értékelés;
- kategória;
- flag és színcímke;
- user vagy AI címke-hozzárendelés változása;
- közvetlen kollekció-hozzárendelés változása;
- egy hozzárendelt kollekció nevének vagy mappájának változása;
- exportált AI-leírás vagy AI-indexelési idő változása;
- EXIF-adat javítása vagy GPS-adat visszanyerése.

Nem növeli:
- az exportedAt újragenerálása;
- az eredeti R2-objektum törlése vagy tárolási státuszának változása;
- thumbnail/preview újragenerálása, ha a sidecar tartalma nem változik.

A tárolási állapot és a metaadat-revízió külön életciklus.

## 4. A lépés — EXIF GPS-adatok strukturált tárolása

### 4.1 Mezők

A photos táblába a következő mezők kerüljenek:

| Mező | Típus | Jelentés |
|---|---|---|
| gps_latitude | REAL NULL | Szélesség WGS84 decimális fokban |
| gps_longitude | REAL NULL | Hosszúság WGS84 decimális fokban |
| gps_altitude | REAL NULL | Magasság méterben, ha az EXIF tartalmazza |

Valid tartomány:
- szélesség: -90 és +90 között;
- hosszúság: -180 és +180 között;
- magasság: lehet negatív vagy pozitív; hiány esetén NULL.

A koordinátapár együtt értelmezendő: ha bármelyik koordináta hiányzik vagy érvénytelen, mindkét koordináta NULL legyen. A GPS nélküli fotó nem kaphat becsült, kézzel megadott vagy kulcsszóból geokódolt koordinátát.

### 4.2 Indexelés és későbbi keresés

A térképes kereső későbbi megvalósításához első körben hagyományos összetett index javasolt:

    CREATE INDEX idx_photos_user_gps
    ON photos(user_id, gps_latitude, gps_longitude);

A keresés földrajzi befoglaló téglalap (bounding box) alapján kérdezheti le a koordinátákat, majd a pontos távolság- vagy térképi szűrés alkalmazásoldalon történhet. Külön térbeli index (például R-Tree) csak valós teljesítménymérés után indokolt; a jelenlegi személyes használatú rendszerben előbb a legegyszerűbb D1-kompatibilis megoldást érdemes fenntartani.

A kulcsszavas helymegjelölés a címkék között marad. Nem része a GPS-indexnek, nem jelenik meg koordinátaként, és nem kerülhet automatikus térképi markerre.

### 4.3 EXIF-feldolgozás és visszamenőleges kitöltés

A jelenlegi API readExif feldolgozása a dátumot, kamerát, objektívet és expozíciós adatokat normalizálja, de a GPS-t nem. A kódmódosítás során:

1. az EXIF-parser GPS szélesség/hosszúság értékeit WGS84 decimális fokra kell alakítani;
2. figyelembe kell venni az N/S és E/W irányjelzőket;
3. érvénytelen, hiányos értéket nem szabad koordinátaként menteni;
4. az eredeti EXIF JSON megmaradhat diagnosztikai forrásként, de a keresés kizárólag a normalizált mezőket használja;
5. az új feltöltések a koordinátákat közvetlenül a fotórekordba írják.

A korábban feltöltött fotók GPS-adatainak visszanyerése külön háttér- vagy adminisztratív feladat legyen. Nem szabad minden fotó részletes nézetének megnyitásakor újra feldolgozni a teljes képfájlt. A backfill csak olyan eredeti JPG-ből dolgozhat, amely még elérhető az R2-ben. Ha az eredeti már csak helyben található, a későbbi Sync-kliens vagy külön újraimportálási folyamat szolgáltathat EXIF-adatot; a szerver nem állíthatja, hogy a GPS hiányzik, ha a fájlt még nem vizsgálta meg.

A backfill legyen újrafuttatható, és a már valid koordinátákat ne írja felül üres vagy hibás eredménnyel.

### 4.4 Adatvédelem

A GPS koordináta pontos helyadat, ezért:
- csak hitelesített tulajdonosi API-n keresztül érhető el;
- nyilvános vagy megosztott nézetben nem jelenhet meg automatikusan;
- a Sidecar v1 helyi, privát archívumban megőrizheti az eredeti EXIF GPS-adatot;
- a térképes kereső későbbi UI-ja nem jelent nyilvános térképmegosztást;
- GPS-adat nem kerülhet általános alkalmazás- vagy analitikai naplóba.

## 5. B lépés — Sync eszközregisztráció

Javasolt sync_devices tábla:

| Mező | Típus | Megjegyzés |
|---|---|---|
| id | TEXT PRIMARY KEY | Véletlen, stabil eszközazonosító |
| user_id | TEXT NOT NULL | Tulajdonos |
| device_name | TEXT NOT NULL | Felhasználó által megadott név |
| token_hash | TEXT NOT NULL UNIQUE | Csak a token kriptográfiai hash-e |
| created_at | TEXT NOT NULL | Párosítás ideje |
| last_seen_at | TEXT NULL | Utolsó hitelesített kérés |
| revoked_at | TEXT NULL | Visszavonás ideje |
| last_acknowledged_change_id | INTEGER NOT NULL DEFAULT 0 | Eszköz által feldolgozott kurzor |

Az eszköz-token egyszer jelenhet meg a párosítási válaszban. Nyers token nem kerülhet D1-be, sidecarba vagy naplóba. A visszavonás azonnal érvényteleníti az eszköz hozzáférését, de nem változtatja meg a fotók tárolási státuszát.

Az első kliensverzió egyetlen aktív eszközzel is működhet, de a tábla ne korlátozza a modellt egyetlen rekordra.

## 6. B lépés — Változásnapló

Javasolt sync_changes tábla:

| Mező | Típus | Megjegyzés |
|---|---|---|
| change_id | INTEGER PRIMARY KEY AUTOINCREMENT | Globális növekvő kurzor |
| user_id | TEXT NOT NULL | Tulajdonos |
| entity_type | TEXT NOT NULL | photo, collection, tag, collection_folder |
| entity_id | TEXT NOT NULL | Módosított rekord |
| photo_id | TEXT NULL | Érintett fotó, ha van |
| change_type | TEXT NOT NULL | Stabil eseménykód |
| created_at | TEXT NOT NULL | UTC időpont |

Első verzióban a változásnapló eseményjelzőket tárol, nem a teljes metaadat-pillanatképet. A Sync minden érintett fotónál lekéri az aktuális sidecart. Ez elkerüli a régi metaadat JSON-ok duplikált tárolását.

Szükséges indexek:
- (user_id, change_id);
- (user_id, photo_id, change_id).

Az események minimális készlete:
- photo_created;
- photo_metadata_updated;
- photo_tags_updated;
- photo_collections_updated;
- photo_trashed;
- photo_restored;
- collection_updated;
- collection_deleted;
- collection_folder_updated;
- photo_exif_updated.

A kliens az eseményeket fotóazonosító szerint összevonhatja egy feldolgozási oldalon belül, de a kurzort csak az oldal minden műveletének sikeres befejezése után léptetheti előre.

### 6.1 Kollekció- és mappamódosítások

Kollekció átnevezése vagy mappaváltása a hozzá rendelt fotók sidecarját is módosítja. Az első verzióban minden érintett fotó külön változásnapló-eseményt és revíziónövelést kapjon.

Kis elemszámnál ez egyetlen D1 batch-ben megoldható. Nagyobb kollekció esetén a módosítás háttérfeladattá váljon, amely lapozva dolgozza fel az érintett fotókat. A felhasználó csak a feladat sikeres lezárása után tekintheti teljesnek a kollekció metaadat-frissítését.

## 7. C lépés — Idempotens visszaigazolások

Javasolt sync_receipts tábla:

| Mező | Típus | Megjegyzés |
|---|---|---|
| id | TEXT PRIMARY KEY | Visszaigazolás azonosító |
| user_id | TEXT NOT NULL | Tulajdonos |
| device_id | TEXT NOT NULL | Párosított eszköz |
| photo_id | TEXT NOT NULL | Fotó |
| sha256 | TEXT NOT NULL | Ellenőrzött eredeti hash |
| file_size | INTEGER NOT NULL | Ellenőrzött fájlméret |
| metadata_revision | INTEGER NOT NULL | A helyben mentett sidecar revíziója |
| verified_at | TEXT NOT NULL | Visszaigazolás ideje |
| result | TEXT NOT NULL | Rögzített eredménykód |

Egyedi kulcs: (device_id, photo_id, sha256).

A visszaigazolás csak akkor fogadható el, ha:
- az eszköz aktív és a tulajdonoshoz tartozik;
- a fotó ugyanahhoz a tulajdonoshoz tartozik;
- a hash és a fájlméret egyezik a fotórekorddal;
- a sidecar revíziója nem régebbi a szerver által elvártnál;
- az eredeti még a megfelelő tárolási állapotban van, vagy a kérés egy korábbi azonos visszaigazolás idempotens ismétlése.

Az R2 törlése külön, újrapróbálható lépés. A D1 visszaigazolás rögzítése és az R2-törlés nem tekinthető egyetlen tranzakciónak.

## 8. Tranzakciós követelmények az API számára

Minden olyan API-művelet, amely a sidecar tartalmát érinti, egyetlen tranzakciós D1-műveletben végezze el:
1. az alapadat módosítását;
2. a kapcsolt táblák módosítását;
3. az érintett fotó(k) metadata_revision értékének növelését;
4. a sync_changes események beszúrását.

A D1 batch használható a kapcsolódó SQL-műveletek atomi csoportosítására, de a jelenlegi API útvonalakat külön át kell alakítani. Nem elég egy eseményt egy későbbi, független kérésben beszúrni.

A változásnapló nem írhat olyan eseményt, amelyhez az adatváltozás nem történt meg. Ha bármelyik művelet hibázik, az egész kapcsolódó tranzakció maradjon sikertelen.

## 9. Indexek és lekérdezési szabályok

A tervezett indexek:

| Index | Cél |
|---|---|
| idx_photos_user_storage_status | Online/helyi státusz szerinti szűrés |
| idx_photos_user_gps | GPS-befoglaló téglalap lekérdezése |
| idx_sync_changes_user_cursor | Változáslista kurzor szerint |
| idx_sync_changes_user_photo | Fotóhoz tartozó változások |
| idx_sync_devices_user_active | Aktív eszközök lekérdezése |
| idx_sync_receipts_device_photo | Idempotens visszaigazolás |

A tényleges indexkészletet a migráció megírásakor a meglévő indexekkel össze kell vetni, nehogy duplikált indexek keletkezzenek.

## 10. Bevezetés előtti ellenőrzőlista

- [ ] D1 biztonsági mentés készült.
- [ ] Az object_key nullable átalakítása stagingen tesztelt.
- [ ] Minden meglévő fotórekord és hash megmaradt.
- [ ] A thumbnail- és preview-kulcsok változatlanok.
- [ ] A tárolási státusz minden meglévő fotónál cloud_pending.
- [ ] A metadata_revision minden meglévő fotónál 1.
- [ ] A GPS nélküli fotók koordinátamezői NULL értékűek.
- [ ] Az EXIF GPS fokokra és előjelekre átalakítása tesztelt és ismert mintaképekkel ellenőrzött.
- [ ] A GPS backfill újrafuttatható és nem ír felül valid koordinátát hibás adattal.
- [ ] A változásnapló esemény és a metaadat-változás atomi.
- [ ] A kollekciómódosítások az összes érintett fotó revízióját frissítik.
- [ ] Az eszköztoken csak hash formában tárolódik.
- [ ] A visszaigazolás ismétlése idempotens.
- [ ] R2-törlés nem történhet hash- és méretellenőrzés nélkül.

## 11. Mi nincs ebben a fázisban

A jelenlegi feladat kizárólag az adatmodell előkészítése. Nem része:
- a D1 migrációk tényleges létrehozása vagy futtatása;
- az API és az EXIF-parser módosítása;
- a Sync Windows alkalmazás fejlesztése;
- a térképes kereső UI vagy kereső API megvalósítása;
- a GPS nélküli képek geokódolása;
- a NAS-mentés automatizálása.

A térképes kereséshez szükséges adatmodell-előkészítés része a GPS koordináták strukturált tárolása és indexelhetősége. A kereső felület és lekérdezési API későbbi, külön fejlesztési fázis.
