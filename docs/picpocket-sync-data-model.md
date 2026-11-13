# PicPocket Sync — végleges D1-adatmodell és változásnapló

**Állapot:** elfogadott tervezési alap a Sync első verziójához  
**Hatókör:** D1-adatmodell, metaadat-revízió, változásnapló, eszközregisztráció, visszaigazolások és szinkronizációs invariánsok.  
**Végrehajtási státusz:** specifikáció; nem migráció és nem alkalmazáskód.

Ez a dokumentum a Sidecar v1 szerződésével és az API-művelettérképpel együtt értelmezendő:
- [Sidecar JSON v1](./picpocket-sidecar-v1.md)
- [API változásnaplózási művelettérkép](./picpocket-sync-api-change-map.md)
- [Sync architektúraterv](./picpocket-sync-plan.md)
- [D1 migrációs terv](./picpocket-sync-migration-plan.md)

## 1. Végleges döntések

1. A D1 marad a felhőbeli metaadatok egyetlen hiteles forrása. A sidecar minden alkalommal ebből készülő pillanatkép.
2. A `metadata_revision` fotónkénti verzió; a `change_id` fiókszintű, globális változási kurzor. A két érték nem helyettesíti egymást.
3. A változásnapló minden eseménye egy fotóhoz kötött. Nincs külön, kliens által értelmezendő kollekció- vagy címke-entitásfolyam. Ha egy kollekció, mappa vagy kategória változása több sidecart érint, minden érintett fotó külön eseményt kap.
4. A változásnapló `photo_id` mezőjére nem kerül idegen kulcs a `photos` táblára. Így a fotó végleges törlése után is megmaradhat a tombstone esemény.
5. A lomtárba helyezés, visszaállítás, végleges törlés és az eredeti R2-tárolási állapot külön Sync-életciklus-esemény. Ezek önmagukban nem növelik a metaadat-revíziót.
6. Az első Windows Sync kiadás egy tulajdonoshoz egy aktív eszközt enged. Az eszköz visszavonása nem változtatja meg a fotók állapotát.
7. A változásnapló az első kiadásban korlátlan ideig megőrzendő. Automatikus takarítás és kurzorlejárat nem része a v1-nek.
8. A Sync csak a sikeresen helyi végleges helyre írt és SHA-256-tal ellenőrzött JPG után kérheti az R2-eredeti törlését.
9. A felhő lomtárának ürítése és a helyi Lomtár ürítése egymástól független művelet.
10. A crop-beállítások nem részei a Sidecar v1-nek, ezért a v1 változásnapló sem kezeli őket metaadat-módosításként.

## 2. A jelenlegi D1-séma ellenőrzött kiindulópontja

A migrációk a repó gyökérszintű `migrations/` könyvtárában vannak, nem az `apps/api/migrations/` alatt. A jelenlegi sorozat `0001_initial.sql`–`0007_collection_folders.sql`.

A Sync szempontjából releváns tényleges táblák:
- `photos`: fotórekord, eredeti R2-kulcs, hash, fájlméret, EXIF és metaadatok;
- `photo_tags` + `tags`: címke-hozzárendelések és címkeforrás;
- `collection_photo_assignments`: közvetlen fotó–kollekció hozzárendelések;
- `collections` + `collection_folders`: kollekciók és mappák;
- `collection_photos`: az alkalmazás kollekciótagságának / Beérkezett állapotának kezelése;
- `photo_crops`: crop-adatok, kizárva a Sidecar v1-ből.

A Sidecar v1 `metadata.collections` tömbjének forrása a közvetlen `collection_photo_assignments` kapcsolat, nem a `collection_photos` számított vagy rendszerbeli tagsága. A Beérkezett rendszerkollekció nem kerül a sidecarba.

A `photos.object_key` jelenleg `TEXT NOT NULL UNIQUE`. Az eredeti R2-objektum archiválás utáni törléséhez nullable-vé kell alakítani. A meglévő `photos.sha256` és `file_size` az eredeti JPG hitelesített azonosító adatai, az archiválás után is megmaradnak.

## 3. A `photos` tábla bővítése

A következő mezők szükségesek:

| Mező | Típus | Alapérték | Szabály |
|---|---|---|---|
| `original_storage_status` | TEXT NOT NULL | `cloud_pending` | `cloud_pending`, `local_verified`, `delete_pending`, `cloud_deleted` |
| `metadata_revision` | INTEGER NOT NULL | `1` | Pozitív, monoton növekvő fotóverzió |
| `local_verified_at` | TEXT NULL | NULL | Sikeres kliensoldali ellenőrzés ideje |
| `local_verified_sha256` | TEXT NULL | NULL | Visszaigazolt eredeti SHA-256 |
| `original_deleted_at` | TEXT NULL | NULL | R2-eredeti törlésének ideje |
| `original_delete_error` | TEXT NULL | NULL | Utolsó, titokmentes R2-törlési hiba |

Az új és migrációkor már meglévő fotók kezdő tárolási állapota `cloud_pending`. A migráció nem feltételez létező helyi példányt.

### 3.1 `object_key` nullable átalakítása

A mező SQL NULL értéket kap, ha az R2-eredetit töröltük. Üres string nem használható hiányjelölésre. A UNIQUE korlátozás a nem NULL kulcsok egyediségét továbbra is biztosítsa.

A táblarebuild előtt a teljes aktuális `photos` definíciót, minden indexet, constraintet és hivatkozást fel kell mérni. Az átalakításnak meg kell őriznie az összes jelenlegi oszlopot, adatot, indexet és idegen kulcsot. A migráció elkészítésekor külön ellenőrizendő a D1/SQLite által támogatott rebuild-sorrend.

### 3.2 Metaadat-revízió szabálya

A `metadata_revision` csak akkor növekszik, ha a Sidecar v1 ténylegesen megváltozik. Egyetlen logikai művelet – például a fotó adatainak és user címkéinek együttes mentése – egyetlen revízióemelést eredményezzen fotónként, nem mezőnként.

Revíziót növel:
- fotó címének, leírásának vagy értékelésének változása;
- kategória-hozzárendelés vagy kategórianév változása;
- flag vagy színcímke változása;
- user vagy AI címke-hozzárendelés változása, illetve a sidecarban megjelenő címkenév változása;
- közvetlen kollekció-hozzárendelés változása;
- hozzárendelt kollekció címének vagy mappájának változása;
- Sidecar v1-ben szereplő normalizált EXIF/GPS vagy AI mező változása.

Nem növel:
- azonos érték újramentése;
- lomtárba helyezés vagy visszaállítás;
- R2-tárolási státusz, R2-kulcs vagy törlési hiba változása;
- thumbnail/preview újragenerálása, ha a sidecar nem változik;
- `exportedAt` újragenerálása;
- crop módosítása a Sidecar v1 kizárása miatt.

A Sidecar v1 jelenlegi `exif` mezői a normalizált EXIF-adatokból készülnek. A GPS mezők D1-bevezetése és EXIF-visszanyerése külön migrációs/implementációs feladat; addig a GPS nem exportálható kitalált vagy becsült értékkel.

## 4. `sync_changes` — fotónkénti változásnapló

A táblában minden sor egy fotóhoz tartozó, kliens által feldolgozandó változást jelez. Az esemény nem tárol teljes sidecar JSON-t; a kliens az esemény után az aktuális sidecar-pillanatképet kéri le.

### 4.1 Kanonikus mezők

| Mező | Típus | Követelmény |
|---|---|---|
| `change_id` | INTEGER PRIMARY KEY AUTOINCREMENT | Globális, monoton kurzor |
| `user_id` | TEXT NOT NULL REFERENCES users(id) | Tulajdonos |
| `photo_id` | TEXT NOT NULL | Fotóazonosító; szándékosan nincs FK a `photos` táblára |
| `change_type` | TEXT NOT NULL | Az alábbi eseményenum egyike |
| `metadata_revision` | INTEGER NULL | Sidecar-változáskor az új revízió; életciklusnál NULL |
| `created_at` | TEXT NOT NULL | UTC időbélyeg |

A `photo_id`-n nincs idegen kulcs, mert a fotórekord végleges törlése után is meg kell őrizni a törlési eseményt. A `user_id` a jelenlegi felhasználói rekordhoz kötött marad.

Javasolt indexek:
- `(user_id, change_id)` — kurzor szerinti lapozás;
- `(user_id, photo_id, change_id)` — fotó eseménytörténete.

A v1-ben nem szükséges `entity_type`, `entity_id` vagy tetszőleges `payload_json`: az eseményfolyam fotónkénti, a változás részleteit az aktuális sidecar adja. Ez csökkenti a kliensoldali protokoll összetettségét.

### 4.2 Eseményenum

| `change_type` | `metadata_revision` | Jelentés |
|---|---:|---|
| `photo_created` | 1 | Új fotó és kezdeti metaadat-pillanatkép |
| `photo_metadata_updated` | új érték | Fotómező, kategória, címke, EXIF vagy AI sidecaradat változott |
| `photo_collections_updated` | új érték | Közvetlen kollekciótagság, kollekciócím vagy mappanév változott |
| `photo_trashed` | NULL | PicPocket-lomtárba került |
| `photo_restored` | NULL | PicPocket-lomtárból visszaállt |
| `photo_permanently_deleted` | NULL | Véglegesen törölt tombstone |
| `photo_original_storage_updated` | NULL | Az eredeti R2-tárolási állapota változott |

A címke-módosítás külön `photo_tags_updated` eseményt is használhat, de a v1 protokollban nem kötelező: a `photo_metadata_updated` elegendő, mivel a kliens a teljes sidecart frissíti. Az implementációban egyetlen egységes esemény is használható minden metaadat-változáshoz; a fenti `photo_collections_updated` külön típus csak diagnosztikai pontosságot ad. A kliens mindkét metaadateseményt azonos módon kezelje.

### 4.3 Mikor kell eseményt létrehozni?

- Új fotó: egy `photo_created` esemény, revízió 1.
- Fotó-metaadat módosítás: fotónként egy metaadatesemény az új revízióval, csak tényleges sidecar-változáskor.
- Kategória átnevezése/törlése: minden érintett fotó külön `photo_metadata_updated`.
- Kollekció átnevezése, mappába helyezése vagy törlése: minden érintett fotó külön `photo_collections_updated`.
- Mappanév-változás vagy mappa törlése: minden, a mappában lévő kollekcióhoz rendelt fotó külön `photo_collections_updated`.
- Fotó lomtárba helyezése/visszaállítása: külön életciklus-esemény, revízióemelés nélkül.
- Végleges fotótörlés: `photo_permanently_deleted` esemény a fotórekord törlése előtt, a törléssel azonos D1 tranzakciós egységben.
- R2-eredeti törlése: `photo_original_storage_updated`, revízióemelés nélkül.

A tömeges API-műveletek minden ténylegesen módosult fotóra írnak eseményt. Ugyanazon fotó egyetlen logikai bulk műveleten belül legfeljebb egyszer kapjon revízióemelést és metaadateseményt.

## 5. `sync_devices` — eszközregisztráció

| Mező | Típus | Követelmény |
|---|---|---|
| `id` | TEXT PRIMARY KEY | Véletlen, stabil eszközazonosító |
| `user_id` | TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE | Tulajdonos |
| `device_name` | TEXT NOT NULL | Felhasználó által megadott név |
| `token_hash` | TEXT NOT NULL UNIQUE | Kizárólag hash, nyers token soha |
| `created_at` | TEXT NOT NULL | Párosítás ideje |
| `last_seen_at` | TEXT NULL | Utolsó hitelesített aktivitás |
| `revoked_at` | TEXT NULL | Visszavonás időpontja |
| `last_acknowledged_change_id` | INTEGER NOT NULL DEFAULT 0 | Utolsó teljesen feldolgozott kurzor |

A v1-ben felhasználónként legfeljebb egy nem visszavont eszköz lehet; ezt részleges egyedi index biztosítsa a `user_id` mezőn, ahol `revoked_at IS NULL`.

A párosító kód rövid életű és egyszer használatos. Sikeres párosításkor a kliens hosszú, véletlen eszköztokent kap, amelyet Windows Credential Managerben kell tárolni. A szerver csak erős, szerveroldali titokkal pepperelt hash-t tároljon. A token nem kerülhet URL-be, logba vagy hibaválaszba. Visszavonás után a token azonnal érvénytelen.

A kurzor mező csak sikeresen feldolgozott teljes változásoldal után frissíthető. A szerver nem léptetheti előre automatikusan a kurzort pusztán attól, hogy az eseményeket visszaadta.

## 6. `sync_receipts` — helyi eredeti visszaigazolása

| Mező | Típus | Követelmény |
|---|---|---|
| `id` | TEXT PRIMARY KEY | Véletlen visszaigazolás-azonosító |
| `user_id` | TEXT NOT NULL REFERENCES users(id) | Tulajdonos |
| `device_id` | TEXT NOT NULL REFERENCES sync_devices(id) | Aktív eszköz |
| `photo_id` | TEXT NOT NULL | Nincs FK, hogy a visszaigazolás megőrizhető legyen |
| `sha256` | TEXT NOT NULL | Ellenőrzött eredeti hash |
| `file_size` | INTEGER NOT NULL | Ellenőrzött bájtméret |
| `verified_at` | TEXT NOT NULL | Visszaigazolás ideje |
| `result` | TEXT NOT NULL | `accepted` vagy `rejected` |

Egyedi kulcs: `(device_id, photo_id, sha256)`.

A sikeres visszaigazolás idempotens. Azonos eszköz, fotó és hash ismételt beküldése ugyanazt az eredményt adja. Eltérő hash vagy fájlméret nem fogadható el. Visszautasított próbálkozást nem szabad sikeres visszaigazolásként kezelni.

A D1 visszaigazolás és a fotó `local_verified` állapota egyetlen D1 batch/tranzakciós egységben írandó. Az R2-törlés külön, idempotens lépés, mert D1 és R2 között nincs közös tranzakció.

## 7. Eredeti fájl tárolási állapotgépe

| Állapot | Jelentés | Következő lépés |
|---|---|---|
| `cloud_pending` | Eredeti JPG R2-ben, helyi példány nincs visszaigazolva | érvényes visszaigazolás után `local_verified` |
| `local_verified` | Végleges helyre írt helyi fájl hash-e egyezik | R2-törlés indítható: `delete_pending` |
| `delete_pending` | R2-törlés folyamatban vagy újrapróbálásra vár | siker esetén `cloud_deleted`, hiba esetén marad |
| `cloud_deleted` | R2-eredeti törölve; helyi archívum az elsődleges | csak külön helyreállítási feltöltés módosíthatja |

A sikeres R2-törlés után:
- `photos.object_key = NULL`;
- `original_deleted_at` beáll;
- `original_storage_status = 'cloud_deleted'`;
- `photo_original_storage_updated` esemény íródik;
- a thumbnail és preview objektum megmarad.

A `local_verified` és `delete_pending` állapotban a felhőbeli eredeti még létezhet. A felület ezt ne jelenítse egyszerűen végleges „Helyben” állapotként.

## 8. Fotó-életciklus és tombstone

A fotó életciklusa továbbra is a `photos.deleted_at` mező:
- NULL: aktív;
- nem NULL: PicPocket-lomtár;
- nincs rekord: véglegesen törölt.

A végleges törléshez szükséges sorrend:
1. tartós `photo_permanently_deleted` esemény létrehozása;
2. R2-objektumok törlése az alkalmazás meglévő hibakezelési szabályai szerint;
3. D1-fotórekord törlése az eseménnyel azonos D1 tranzakciós egységben.

Mivel az R2-művelet nem tranzakciózható a D1-gyel, a megvalósításnak kezelnie kell azt az esetet, amikor az R2-törlés sikerült, de a D1-művelet nem. A törlés idempotens újrapróbálása szükséges; a tombstone ne duplikálódjon korlátlanul. Ehhez a végleges törlési művelet kapjon stabil műveletazonosítót vagy ellenőrizze, hogy a tombstone már létrejött-e.

A lomtár ürítése fotónként ugyanilyen tartós törlési eseményt hoz létre. A felhőbeli végleges törlés nem ad utasítást a helyi Lomtár ürítésére.

## 9. Változásnapló és Sync API protokoll

### 9.1 Lekérés

A kliens a legutóbbi teljesen feldolgozott `change_id` után kér változásokat, rendezett és lapozott formában. A válasz legalább:
- `changes[]`: `changeId`, `photoId`, `changeType`, `metadataRevision`;
- `nextCursor`: az oldal utolsó visszaadott change ID-ja;
- `hasMore`: van-e további oldal.

Az események csak invalidációs jelzések. Metaadat-eseménynél a kliens lekéri az aktuális Sidecar v1 pillanatképet, és a helyi JSON-t atomikusan frissíti. Lomtár- és törlési eseménynél a megfelelő helyi életciklus-műveletet végzi.

### 9.2 Kurzor-kezelés

1. A kliens lekéri a következő oldalt.
2. A teljes oldalt tartósan elmenti helyi feldolgozási sorba.
3. Minden eseményt idempotensen feldolgoz.
4. Csak az oldal összes eseményének sikeres feldolgozása után frissíti a helyi kurzort.
5. A szerver a kliens által visszaigazolt kurzort rögzíti a `sync_devices.last_acknowledged_change_id` mezőben.

Hiba vagy összeomlás esetén a kliens ugyanazt az oldalt újra feldolgozhatja. A helyi fájlműveleteknek és sidecar-frissítéseknek ezért idempotensnek kell lenniük.

### 9.3 Megőrzés és teljes újraszinkron

A v1-ben a `sync_changes` sorokat nem töröljük automatikusan. Ez kiküszöböli a kurzorlejárat és az eseménytakarítás bonyolultságát. Későbbi optimalizáció csak akkor vezethető be, ha a szerver képes egyértelműen `resync_required` állapotot adni és teljes leltárt szolgáltatni.

## 10. D1 tranzakciós követelmények

A D1 és R2 között nincs elosztott tranzakció. Minden D1-en belüli logikai változtatásnál az adat, a fotórevízió és a változásnapló ugyanabban a D1 batch-ben/tranzakciós egységben szerepeljen.

### 10.1 Egy fotó módosítása

A fotó adatainak, címkéinek és revíziójának módosítása egyetlen logikai tranzakció. A rendszer a módosítás előtti és utáni Sidecar v1 releváns állapotot hasonlítja össze. Ha nincs eltérés, nincs revízióemelés és esemény.

### 10.2 Tömeges módosítás

A tömeges műveletek fotónként csak egyszer növelik a revíziót. A módosítás, revízióemelés és eseménybeszúrás azonos batch-ben történik minden feldolgozási egységen belül. Ha a teljes kérés több batch-re bomlik, a válaszban pontosan jelezni kell a részleges feldolgozást; a Sync kurzor nem léphet át olyan eseményen, amelynek helyi feldolgozása nem történt meg.

### 10.3 Kategória-, kollekció- és mappanév változás

Ezek több fotó sidecarját érinthetik. Az érintett fotók azonosítása a módosítás előtt történjen. A parent rekord módosítása és az összes érintett fotó revíziója/eseménye egy atomi D1-műveleti egység legyen.

Ha az érintett fotók száma meghaladja a biztonságosan egy Worker-kérésben kezelhető mennyiséget, a műveletet előbb külön feladat-/állapotgéppel kell megtervezni. Nem elfogadható olyan megoldás, amely átnevezi a kollekciót, de csak később és bizonytalanul frissíti a fotórevíziókat. A v1 első implementációja korlátozhatja az egy műveletben kezelhető érintett fotók számát, de ezt validálni és dokumentálni kell.

## 11. Kötelező indexek és korlátozások

A migrációban létrehozandó:
- `sync_changes(user_id, change_id)`;
- `sync_changes(user_id, photo_id, change_id)`;
- `sync_devices(token_hash UNIQUE)`;
- részleges egyedi index egy aktív eszközre felhasználónként;
- `sync_receipts(device_id, photo_id, sha256 UNIQUE)`;
- szükséges idegen kulcsok a `users` és `sync_devices` kapcsolatokhoz.

A változásnapló `photo_id` és a visszaigazolás `photo_id` mezője szándékosan nem hivatkozik idegen kulccsal a `photos` táblára, mert a fotó törlése után is meg kell őrizni a Sync-történetet.

## 12. Elfogadási feltételek

A modell akkor tekinthető implementálhatónak, ha tesztek igazolják:

1. Minden Sidecar v1-et érintő módosítás pontosan egy revízióemelést és legalább egy fotóeseményt eredményez.
2. Az azonos metaadat újramentése nem növeli a revíziót.
3. Kategória-, kollekció- vagy mappanév módosítása minden érintett fotót frissít.
4. A címke- és kollekciókapcsolatok forrása a tényleges `photo_tags` és `collection_photo_assignments` táblák.
5. A `collection_photos` Beérkezett/rendszerbeli tagsága nem kerül a Sidecar v1 `collections` tömbjébe.
6. A lomtárba helyezés és visszaállítás nem növeli a metaadat-revíziót, de külön eseményt generál.
7. A végleges törlés után is lekérhető a tombstone.
8. A változásnapló `photo_id` értéke nem vész el a fotórekord törlésekor.
9. R2-eredeti csak helyes hash és méret visszaigazolása után törölhető.
10. R2-törlési hiba esetén a fotó `delete_pending` állapotban marad, és biztonságosan újrapróbálható.
11. A thumbnail és preview megmarad az eredeti R2-törlése után.
12. A kurzor csak a teljes oldal helyi feldolgozása után lép előre.
13. Visszavont eszköztoken többé nem lehet használni.
14. A helyi archívum és a NAS-mentés állapota külön kezelendő.

## 13. Implementációs sorrend

1. D1 migráció: `photos` Sync-mezők, nullable `object_key`, GPS mezők és indexek.
2. D1 migráció: `sync_devices`, `sync_changes`, `sync_receipts` és indexek.
3. Közös API helper a metaadat-módosítás, revízió és esemény tranzakciós kezelésére.
4. Fotó PATCH, kategória és címke végpontok átállítása.
5. Kollekció-, mappa- és tömeges végpontok fan-out revíziózása.
6. Lomtár, visszaállítás és tombstone kezelés.
7. Sidecar export API és változáslista API.
8. Eszközpárosítás, tokenellenőrzés és visszavonás.
9. Helyi SHA-256 visszaigazolás és R2-törlési állapotgép.
10. Windows kliens, helyi SQLite és helyreállítási tesztek.

**Végrehajtási korlát:** ez a dokumentum végleges adatmodell-szerződés a Sync v1 fejlesztéséhez. Nem tartalmaz futtatható SQL-migrációt, és elkészítése nem változtatja meg az alkalmazást, a D1 adatbázist vagy a deployolt Workert.
