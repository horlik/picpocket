# PicPocket Sync — D1-adatmodell és szinkronizációs állapotgép

**Állapot:** részletes tervezési specifikáció  
**Kapcsolódó dokumentum:** [picpocket-sync-plan.md](./picpocket-sync-plan.md)  
**Hatókör:** adatmodell, változásnapló, eszközregisztráció, szinkronizációs állapotok és tranzakciós szabályok.  
**Nem végrehajtási terv:** az alábbi SQL-részletek javaslatok, nem alkalmazható migrációk. A működő adatbázis és API nem változott.

## 1. Tervezési alap

A jelenlegi adatmodellben a fotó metaadatai több helyen találhatók:
- `photos`: fájlnév, SHA-256, méret, méretek, készítés dátuma, cím, leírás, értékelés, EXIF, zászló és színjelölés;
- `photo_tags` és `tags`: címkék, a címke forrásával;
- `collection_photo_assignments`: közvetlen kollekció-hozzárendelések;
- `collections` és `collection_folders`: kollekciók és mappáik;
- `photo_crops`: nem destruktív kivágási beállítások.

A Sync-nek ezekből kell egyetlen, teljes sidecar-pillanatképet előállítania. Nem szabad külön, kézzel karbantartott metaadatmásolatot bevezetni a felhőben.

A megoldás három egymástól független változástípust kezel:
1. **Eredeti fájl állapota:** R2-ben van-e még az eredeti, illetve igazolta-e a PC a helyi példányt.
2. **Fotó-metaadat állapota:** változott-e a sidecar tartalma.
3. **Fotó életciklusa:** aktív, PicPocket-lomtárban van, vagy véglegesen törölték.

Ezeket nem szabad egyetlen státuszmezőbe összemosni. Például egy fotó lehet egyszerre `cloud_deleted` és `trashed`.

## 2. Javasolt D1-táblák

### 2.1 `photos` bővítése

A jelenlegi `object_key TEXT NOT NULL UNIQUE` mező nem elegendő, ha az eredeti R2-objektum törlése után is meg kell őrizni a fotórekordot. A mező a migrációban nullable-vé alakítandó vagy új, nullable eredeti objektumkulcs-mező bevezetése szükséges. A D1/SQLite oszlop-átalakítási lehetőségeit a tényleges migráció készítésekor ellenőrizni kell.

Javasolt új mezők:

| Mező | Típus | Jelentés |
|---|---|---|
| `original_storage_status` | TEXT | `cloud_pending`, `local_verified`, `delete_pending`, `cloud_deleted` |
| `metadata_revision` | INTEGER | A sidecar tartalmának monoton növekvő revíziója |
| `local_verified_at` | TEXT NULL | A sikeres helyi ellenőrzés időpontja |
| `local_verified_sha256` | TEXT NULL | A kliens által visszaigazolt SHA-256 |
| `original_deleted_at` | TEXT NULL | Az R2-eredeti törlésének időpontja |
| `original_delete_error` | TEXT NULL | Utolsó R2-törlési hiba rövid, titokmentes leírása |

Alapértékek:
- új feltöltés: `original_storage_status = 'cloud_pending'`;
- `metadata_revision = 1`;
- a többi új mező NULL.

A `photos.sha256` és `file_size` a feltöltött eredetihez tartozó elvárt érték. Ezek a rekord élettartama alatt változatlanok. A Sync visszaigazolásakor a kapott hash-t ezekhez kell hasonlítani.

**Fontos:** a fotórekordot a sikeres Sync után sem szabad törölni. Az eredeti R2-kulcs NULL lehet, de a fotó, a thumbnail, a preview, a kollekció- és címkekapcsolatok megmaradnak.

### 2.2 `sync_devices`

Az első kiadás egyetlen aktív eszközt támogat, de a tábla több eszközre is bővíthető legyen.

Javasolt mezők:
- `id` TEXT PRIMARY KEY — stabil eszközazonosító;
- `user_id` TEXT NOT NULL;
- `device_name` TEXT NOT NULL;
- `token_hash` TEXT NOT NULL UNIQUE;
- `created_at` TEXT NOT NULL;
- `last_seen_at` TEXT NULL;
- `revoked_at` TEXT NULL;
- `last_acknowledged_change_id` INTEGER NOT NULL DEFAULT 0.

A nyers token csak a párosítási válaszban jelenhet meg egyszer. D1-ben kizárólag erős kriptográfiai hash tárolható. A token-ellenőrzésnél összehasonlításra alkalmas, biztonságos hash-ellenőrzést kell alkalmazni; a token ne legyen naplózható.

Az első verzióban egy felhasználóhoz egy aktív eszköz regisztrálható. Új gép párosításakor a régi eszközt a felhasználó kifejezetten visszavonja vagy lecseréli. Az eszköz visszavonása nem változtathatja meg a fotók tárolási állapotát.

### 2.3 `sync_changes`

A változásnapló adja a szinkronizáció alapját. Nem szabad kizárólag `updated_at` dátumokból következtetni.

Javasolt mezők:

| Mező | Típus | Jelentés |
|---|---|---|
| `change_id` | INTEGER PRIMARY KEY AUTOINCREMENT | Globális, monoton változásazonosító |
| `user_id` | TEXT NOT NULL | Tulajdonos |
| `entity_type` | TEXT NOT NULL | `photo`, `collection`, `tag`, `collection_folder` |
| `entity_id` | TEXT NOT NULL | Érintett rekord azonosítója |
| `photo_id` | TEXT NULL | Ha fotóhoz köthető, az érintett fotó |
| `change_type` | TEXT NOT NULL | Például `photo_updated`, `photo_trashed`, `photo_restored`, `collection_updated` |
| `created_at` | TEXT NOT NULL | Esemény időpontja |

Indexek:
- `(user_id, change_id)`;
- `(user_id, photo_id, change_id)`.

A változásnapló nem tartalmaz eredeti képfájlt és nem helyettesíti a D1 aktuális rekordjait. Eseményjelző: a Sync a változás alapján lekéri a teljes, aktuális sidecar-pillanatképet.

Minden olyan API-műveletnek, amely sidecar-t érintő adatot módosít, ugyanabban a D1 tranzakcióban kell bejegyzést írnia a változásnaplóba. Ha az adatváltozás sikeres, de a naplóbejegyzés hiányzik, a kliens nem fogja észrevenni a módosítást.

### 2.4 `sync_receipts`

A visszaigazolások idempotenciáját és auditálhatóságát biztosítja.

Javasolt mezők:
- `id` TEXT PRIMARY KEY;
- `user_id` TEXT NOT NULL;
- `device_id` TEXT NOT NULL;
- `photo_id` TEXT NOT NULL;
- `sha256` TEXT NOT NULL;
- `file_size` INTEGER NOT NULL;
- `verified_at` TEXT NOT NULL;
- `result` TEXT NOT NULL.

Egyedi kulcs: `(device_id, photo_id, sha256)`.

Ha a kliens ugyanazt a visszaigazolást újraküldi, a szerver ugyanazt a már rögzített eredményt adja vissza, és nem hajt végre új, eltérő műveletet. Más hash-sel érkező visszaigazolást el kell utasítani.

## 3. A változásnapló pontos szabályai

### Fotóhoz kötött események

Új változásnapló-bejegyzés szükséges:
- cím vagy leírás változásakor;
- értékelés, zászló vagy színjelölés változásakor;
- címke hozzáadásakor vagy eltávolításakor;
- kollekcióhoz rendeléskor vagy onnan eltávolításkor;
- crop-beállítás módosításakor, ha az exportált sidecar része;
- lomtárba helyezéskor;
- lomtárból visszaállításkor.

A fotó `metadata_revision` mezője minden sidecar-t érintő változáskor eggyel nő. A törlési/életciklus-változás is naplózandó, de a fájl tárolási státusza ettől független.

### Kollekció- és mappaváltozások

Egy kollekció átnevezése vagy másik mappába helyezése több száz fotó sidecarját is érintheti. Két lehetséges stratégia van:
- **A változásnaplóban minden érintett fotó külön eseményt kap.** Egyszerű kliensoldali feldolgozás, de sok írás.
- **Kollekciószintű esemény keletkezik, a kliens lekéri az érintett fotók listáját és revízióját.** Kevesebb naplóbejegyzés, összetettebb API.

Az első verzióban az első stratégia javasolt, mert a személyes archívum várható méreténél egyszerűbb és könnyebben ellenőrizhető. A kollekciómódosító API-nak lapozva kell megkeresnie az érintett fotókat, és a módosítás teljes feldolgozását megbízhatóan kell végrehajtania. Nagy elemszámnál ezt háttérfeladatként kell kezelni, nem egyetlen hosszú Worker-kérésben.

### Változásnapló megőrzése és teljes újraszinkron

A Sync kurzor egy `change_id`. A szerver a kurzor utáni változásokat lapozva adja vissza.

Ha a kliens kurzora a megőrzési idő miatt már nem használható:
- a szerver `resync_required` választ ad;
- a kliens teljes metaadat-leltárt kér;
- a helyi JPG-ket nem tölti le újra, ha a helyi állapotadatbázis és a hash egyezik;
- az aktív és lomtárbeli státuszokat egyezteti;
- csak a hiányzó vagy eltérő metaadat-sidecarokat frissíti.

Az események törlése csak úgy történhet, hogy az aktív eszköz biztosan túlhaladt rajtuk, vagy a szerver teljes újraszinkronizálást kérhet. Az első verzióban a változásnapló korlátlan megőrzése is elfogadható lehet, mert a személyes használatú rendszer eseményszáma várhatóan kezelhető. Ezt mérés alapján később lehet optimalizálni.

## 4. Állapotgépek

### 4.1 Eredeti R2-fájl állapota

| Állapot | Jelentés | Megengedett következő állapot |
|---|---|---|
| `cloud_pending` | Eredeti az R2-ben, nincs ellenőrzött helyi példány | `local_verified` |
| `local_verified` | A kliens az eredetit a végleges helyére mentette, hash egyezik | `delete_pending` |
| `delete_pending` | A szerver R2-törlést kezdeményezett | `cloud_deleted` vagy marad `delete_pending` hiba esetén |
| `cloud_deleted` | Az R2-eredeti törölve; a helyi példány az elsődleges | csak helyreállítási feltöltés külön művelettel |

Nincs visszalépés automatikusan `cloud_deleted` állapotból `cloud_pending` állapotba. A helyi eredeti elvesztése esetén ez külön helyreállítási folyamat.

### 4.2 Fotó életciklusa

A jelenlegi `deleted_at` mező továbbra is az életciklust jelöli:
- `deleted_at IS NULL`: aktív;
- `deleted_at IS NOT NULL`: PicPocket-lomtárban;
- nincs rekord: véglegesen törölték a felhőből.

A helyi archívum aktív és lomtárbeli fájljai ennek megfelelően külön mappában vannak. A végleges felhőbeli törlés nem törli a helyi lomtárat.

### 4.3 Metaadat állapota

A `metadata_revision` a sidecar tartalmának revíziója. A kliens minden fotónál elmenti az utoljára helyben alkalmazott revíziót. Ha a szerver nagyobb revíziót jelez, a JSON frissítendő. Ha egyenlő, nincs teendő.

A revízió nem azonos a változásnapló `change_id` értékével:
- `change_id`: a teljes fiók változási sorrendje;
- `metadata_revision`: egyetlen fotó sidecarjának verziója.

## 5. Az R2-eredeti törlésének tranzakciós folyamata

A D1 és R2 nem vesz részt közös adatbázis-tranzakcióban. Ezért a folyamat szándékosan több lépésből áll.

1. A Sync letölti az R2 eredetit ideiglenes fájlba.
2. A kliens ellenőrzi a fájlméretet és SHA-256 értéket.
3. A kliens atomikusan végleges helyre mozgatja a JPG-t és a JSON-t.
4. A kliens elküldi a visszaigazolást: device ID, photo ID, hash, méret, metadata revision.
5. A Worker ellenőrzi, hogy az eszköz aktív, a fotó tulajdonosa egyezik, a hash és a méret a D1-rekorddal egyezik.
6. A Worker D1-ben rögzíti a visszaigazolást, és az eredeti státuszát `local_verified` értékre állítja. Ez idempotens.
7. A Worker a státuszt `delete_pending` értékre állítja, majd törli az R2 eredeti objektumát.
8. Sikeres R2-törlés után D1-ben `cloud_deleted` állapot és `original_deleted_at` időpont kerül rögzítésre, az `object_key` pedig NULL lesz.
9. Ha a Worker a 7. lépés után, de a 8. előtt hibázik, a következő futás `delete_pending` állapotból újrapróbálja a törlést. Az R2 delete idempotens.
10. A kliens a visszaigazolás válaszából megkapja a végső tárolási státuszt.

**Kritikus szabály:** a szerver soha nem törölhet R2-eredetit olyan visszaigazolás alapján, amelynek hash-e vagy fájlmérete nem egyezik a D1-ben rögzített értékekkel. A kliens soha nem küldhet visszaigazolást a fájl végleges helyre írása előtt.

## 6. API-válaszok és idempotencia

A változáslista egy lehetséges válasza:

```json
{
  "ok": true,
  "changes": [
    {
      "changeId": 105,
      "entityType": "photo",
      "entityId": "photo-id",
      "photoId": "photo-id",
      "changeType": "photo_updated"
    }
  ],
  "nextCursor": 105,
  "hasMore": false
}
```

A Sync csak akkor mentheti el a `nextCursor` értéket, ha az adott oldal minden szükséges műveletét sikeresen feldolgozta. Ha az oldal részben sikerült, a kliens a régi kurzorról újra lekérheti; a műveleteknek ezért idempotensnek kell lenniük.

A kliens a szervertől kapott változási oldalt először helyi feldolgozási sorba mentse. A helyi állapotadatbázisban külön legyen:
- utoljára teljesen feldolgozott kurzor;
- folyamatban lévő change ID-k;
- fotónként helyi fájlútvonal, hash, metaadat-revízió és életciklus-státusz.

A kurzor csak akkor léphet előre, ha az adott oldal összes eseménye befejeződött.

## 7. Helyi állapotadatbázis

A Windows kliens lokális SQLite adatbázisa legalább ezeket tárolja:

### `local_photos`
- `photo_id` PRIMARY KEY;
- `relative_original_path`;
- `relative_sidecar_path`;
- `sha256`;
- `file_size`;
- `metadata_revision`;
- `local_status` (`active`, `trash`, `missing`, `conflict`);
- `last_verified_at`.

### `sync_state`
- `id` (egy rekord);
- `device_id`;
- `last_applied_change_id`;
- `last_successful_sync_at`;
- `schema_version`.

### `pending_operations`
- `operation_id`;
- `photo_id`;
- `operation_type`;
- `state`;
- `last_error`;
- `created_at`;
- `updated_at`.

A helyi adatbázis újraépíthető legyen a fájlok és egy teljes szerveroldali leltár alapján, de normál esetben nem kell minden futáskor újraépíteni.

## 8. Lomtár és visszatöltés pontos szabályai

### PicPocketből a helyi lomtárba

- A `photo_trashed` esemény hatására a JPG és JSON együttesen átkerül a helyi Lomtár dátum szerinti almappájába.
- A műveletet a helyi SQLite-ban naplózni kell, hogy összeomlás után folytatható legyen.
- Ha csak az egyik fájl létezik, a program ne törölje a másikat; jelezzen részleges állapotot.
- Ha a helyi fájl hiányzik, a helyi állapot `missing` legyen; az R2-ben már nem lévő eredetit a Sync nem tudja automatikusan pótolni.
- A PicPocketben véglegesen ürített lomtár nem ad utólag helyi törlési utasítást.

### Helyi lomtárból visszatöltés

A visszatöltés külön, felhasználó által indított művelet. A Sync a JPG-t és a JSON-t együtt küldi fel.

A szerver két esetet különböztet meg:
1. A fotó rekordja még megvan a PicPocket-lomtárban: ugyanazt a rekordot állítja vissza, az eredeti R2-objektumot újra létrehozza, és a korábbi photo ID-t megtartja.
2. A fotó rekordját a felhőben véglegesen törölték: újraimportálási eljárás szükséges. Az eredeti photo ID csak akkor használható újra, ha nincs ütközés és a hivatkozási szabályok ezt lehetővé teszik. Egyébként új ID jön létre, és a sidecarban szereplő régi ID `sourcePhotoId` mezőként megőrizhető.

A feltöltés előtt a szerver ellenőrzi:
- JPEG érvényesség;
- méretkorlát;
- SHA-256;
- sidecar `schemaVersion`;
- a sidecar photo ID-ja és az API-kérés konzisztenciája;
- kollekció- és címkeazonosítók érvényessége.

Ha a kollekció már nem létezik, a fotó a Beérkezett kollekcióba kerül, és a Sync megmutatja a felhasználónak, mely hozzárendelések nem állíthatók vissza.

## 9. Konkrét biztonsági invariánsok

A megvalósításban automatikus teszteknek kell bizonyítaniuk:

1. R2-eredeti nem törölhető érvényes helyi hash-visszaigazolás nélkül.
2. Hash- vagy méreteltérés esetén a fotó `cloud_pending` marad.
3. Ismételt visszaigazolás nem okoz hibás státuszváltást.
4. R2-törlési hiba esetén a rekord `delete_pending` marad, és újrapróbálható.
5. A thumbnail és preview törlése nem része az eredeti archiválási folyamatnak.
6. A fotó D1-rekordja az R2-eredeti törlése után is megmarad.
7. A helyi fájl törlése nem hoz létre felhőbeli törlési eseményt.
8. A felhőbeli lomtárba helyezés nem változtatja meg az eredeti tárolási státuszát.
9. A helyi lomtár ürítése nem küld törlést a PicPocket API-nak.
10. A változásnapló kurzora csak sikeresen feldolgozott oldalak után lép előre.
11. A metaadat-revízió növekszik minden olyan módosításkor, amely a JSON-t megváltoztatja.
12. Kollekció átnevezése után az érintett sidecarok a következő szinkronban frissülnek.

## 10. Megvalósítási sorrend

1. A meglévő adatbázis-migrációs stratégia ellenőrzése, különösen az `object_key` nullable-vé alakítása.
2. Új mezők és táblák migrációs tervének elkészítése.
3. A jelenlegi API-módosító útvonalak feltérképezése, hogy mindegyik naplózza a sidecar-változásokat.
4. Sidecar-export lekérdezés kialakítása a jelenlegi táblákból.
5. Eszközpárosítás és token-hitelesítés.
6. Változáslista és teljes leltár API.
7. Letöltési visszaigazolás és R2-törlési folyamat.
8. Windows kliens és helyi SQLite.
9. Lomtár és visszatöltés.
10. Hibainjektálásos és helyreállítási tesztek.

---

**Végrehajtási korlát:** ebben a specifikációban nincs futtatható migráció, nincs Worker-módosítás és nincs Windows-kliens kód. A fejlesztés csak a terv jóváhagyása után kezdődjön.


## 11. Tárolási hely megjelenítése a PicPocket felületén

Az eredeti JPG tárolási helye minden fotónál önálló, a felhasználó számára látható tulajdonság. Nem elegendő ezt kizárólag a Windows Sync alkalmazásban megjeleníteni.

A jelzés jelenjen meg:
- a galéria minden fotóján egy kisméretű, jól felismerhető státuszjelzésként;
- a fotó részletes nézetében szövegesen, a pontosabb állapottal;
- a galéria szűrői között külön „Online” és „Helyben” lehetőségként.

Felületi állapotok:

| D1 állapot | Felületi jelzés | Jelentés |
|---|---|---|
| `cloud_pending` | Online | Az eredeti JPG az R2-ben található. |
| `local_verified` | Helyben | A helyi példány ellenőrzése sikeres; az R2-eredeti még megmaradhat. |
| `delete_pending` | Helyi – felhő törlése folyamatban | A helyi példány ellenőrzött, az R2-törlés folyamatban van vagy újrapróbálásra vár. |
| `cloud_deleted` | Helyben | Az R2-eredeti törölve; a helyi példány az elsődleges. |

A „Helyben” jelzés kizárólag a Sync által ellenőrzött elsődleges PC-archívumot jelenti. Nem jelent NAS-mentést vagy második biztonsági példányt. A felület ezt a részletes nézetben tegye egyértelművé.

A tárolási állapot nem keverhető össze a fotó életciklusával: egy fotó lehet online vagy helyben tárolt, és ettől függetlenül lehet aktív vagy a PicPocket lomtárában.
