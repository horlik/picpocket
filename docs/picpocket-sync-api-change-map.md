# PicPocket API — Sync változásnaplózási művelettérkép

**Állapot:** kódfeltárás és tervezési javaslat  
**Vizsgált forrás:** `apps/api/src/index.ts` a dokumentum elkészítésekor elérhető `main` ág  
**Cél:** azonosítani, mely API-műveletek változtatják meg a Sidecar v1 tartalmát, és hol kell majd metaadat-revíziót, illetve Sync-eseményt rögzíteni.

Ez a dokumentum nem módosítja az API-t, a D1-sémát vagy az alkalmazás működését. A sorszámok a vizsgált forrásállapot tájékoztató sorszámai; kódmódosítás előtt újra ellenőrizendők.

## 1. Alapelv

A változásnapló nem az endpoint-hívásokat naplózza általánosságban, hanem a ténylegesen megváltozott, Sync által exportált adatokat.

Egy művelet akkor igényel fotórevíziót, ha megváltoztatja a Sidecar v1 bármely mezőjét:
- fotó alapadatai és EXIF;
- cím, leírás, értékelés, kategória, flag, színcímke;
- címke-hozzárendelések;
- kollekció-hozzárendelések;
- a sidecarban megjelenő kollekció- vagy mappanevek.

A tárolási státusz, R2-kulcsok, helyi Sync-állapot és a lomtárba helyezés önmagában nem része a Sidecar v1 metaadatának. Ezekhez külön Sync-életciklus esemény kell, de nem szabad automatikusan növelni a `metadata_revision` értékét.

## 2. Fotó végpontok

| Végpont | Művelet | Sidecar érintett? | Javasolt revízió/esemény |
|---|---|---:|---|
| `POST /api/photos` | Új fotó feltöltése, EXIF mentése, Beérkezett hozzárendelés | igen | Új rekord: revízió 1; `photo_created` |
| `DELETE /api/photos/:id` | Lomtárba helyezés | nem | Ne növelje a metaadat-revíziót; `photo_trashed` |
| `POST /api/photos/:id/restore` | Visszaállítás a lomtárból | nem | Ne növelje; `photo_restored` |
| `DELETE /api/photos/:id/permanent` | Végleges törlés R2-ből és D1-ből | a rekord megszűnik | `photo_permanently_deleted` tombstone esemény szükséges a Sync-kliensek értesítésére |
| `DELETE /api/trash` | Lomtár teljes ürítése | a rekordok megszűnnek | Fotónként vagy törlési csomagként tartós törlési esemény szükséges |
| `PATCH /api/photos/:id` | Cím, leírás, értékelés, flag, színcímke, user címkék cseréje | igen | Csak tényleges változáskor +1; `photo_metadata_updated` és/vagy `photo_tags_updated` |
| `PATCH /api/photos/:id/category` | Kategória-hozzárendelés módosítása | igen | Csak tényleges változáskor +1; `photo_metadata_updated` |
| `PATCH /api/bulk/photos/category` | Tömeges kategóriamódosítás | igen | Minden ténylegesen módosult fotón +1; fotónként esemény |
| `PATCH /api/photos/:id/rating` | Értékelés módosítása | igen | Csak tényleges változáskor +1; `photo_metadata_updated` |
| `PATCH /api/photos/:id/labels` | Flag és színcímke módosítása | igen | Csak tényleges változáskor +1; `photo_metadata_updated` |

### 2.1 Kiemelt megjegyzések

**Feltöltés:** az R2 feltöltés és a D1 rekord létrehozása jelenleg több lépésben történik. A D1 oldali fotórekord, Beérkezett hozzárendelés és `photo_created` esemény egyetlen batch/tranzakciós egységben szerepeljen. A R2 feltöltés nem vonható D1-tranzakcióba; hiba esetén a meglévő R2-kompenzáló törlés logikája maradjon.

**Fotó PATCH:** a jelenlegi végpont több külön D1-kérést hajt végre: fotómezők frissítése, user címkék törlése, címkék létrehozása/lekérdezése és hozzárendelése. Ezt egy tranzakciós egységbe kell majd szervezni. A címke-hozzárendelések cseréjénél a végső állapotot kell összehasonlítani a korábbival; azonos címkelista mentése ne generáljon felesleges revíziót.

**Tömeges kategóriamódosítás:** a jelenlegi kód 100-as csoportokban dolgozik. A revíziót és eseményt ugyanabban a batch-ben kell frissíteni, mint az adott csoport fotóit. A részben sikerült csoportok eredményét pontosan kell visszaadni; egy teljes kérés nem kezelhető egyetlen atomi műveletként, ha több batch fut.

**Lomtár:** a lomtárba helyezés és visszaállítás a fotó Sync-életciklusát módosítja, de nem a Sidecar v1 metaadatát. A Sync-változásnaplónak ettől függetlenül jeleznie kell a helyi kliensnek, hogy a JPG+JSON pár a helyi Lomtárba mozgatandó vagy onnan visszaállítandó.

**Végleges törlés:** a rekord törlése után nem maradhat csak a fotó rekordjához kötött esemény, ezért a törlési eseménynek tartósan meg kell őriznie a `photo_id` értéket. A Sync-kliensnek különbséget kell tudnia tenni a lomtár és a végleges törlés között.

## 3. Kollekció végpontok

A Sidecar v1 a közvetlen kollekció-hozzárendeléseket, valamint a kollekció címét és mappájának címét is exportálja. Emiatt nem csak a fotóhoz rendelt/eltávolított kollekcióműveletek relevánsak.

| Végpont | Művelet | Érintett fotók | Javasolt revízió/esemény |
|---|---|---|---|
| `POST /api/collections` | Új kollekció | nincs meglévő fotó | Nincs fotórevízió, amíg nincs hozzárendelés |
| `PATCH /api/collections/:id` | Kollekció címének/leírásának/mappájának módosítása | minden közvetlenül hozzárendelt fotó | Ha title vagy folder változik: érintett fotónként +1; `photo_collections_updated` |
| `DELETE /api/collections/:id` | Kollekció törlése, fotók áthelyezése Beérkezettbe, ha szükséges | minden hozzárendelt fotó | Érintett fotónként +1; `photo_collections_updated` |
| `POST /api/collections/:id/photos` | Egy fotó hozzárendelése | az adott fotó, ha ténylegesen új hozzárendelés | +1; `photo_collections_updated` |
| `POST /api/bulk/collections/:id/photos` | Több fotó hozzárendelése | minden ténylegesen módosult fotó | Fotónként +1 és esemény |
| `DELETE /api/collections/:id/photos/:photoId` | Fotó eltávolítása kollekcióból | az adott fotó | +1; `photo_collections_updated` |

A jelenlegi kód a kollekció-hozzárendelésnél a `collection_photo_assignments` mellett a Beérkezett állapotát kezelő `collection_photos` táblát is módosítja. A változásnapló szempontjából a Sidecar v1 által exportált közvetlen hozzárendelési állapot a mérvadó; a Beérkezett rendszerkollekció nem kerül a sidecar `collections` tömbjébe.

A kollekció átnevezése és mappaváltása különösen fontos: egyetlen kollekciómódosítás sok fotó sidecarját változtathatja meg. A fotórevíziók és események feldolgozása nagy kollekció esetén lapozott háttérfeladatot igényelhet. A kollekciómódosítást nem szabad teljesnek tekinteni, amíg az összes érintett fotó revíziója frissült.

## 4. Mappavégpontok

| Végpont | Művelet | Érintett fotók | Javasolt revízió/esemény |
|---|---|---|---|
| `POST /api/collection-folders` | Új mappa | nincs, amíg nincs benne kollekció | Nincs fotórevízió |
| `PATCH /api/collection-folders/:id` | Mappanév módosítása | az adott mappában lévő kollekciók összes fotója | Fotónként +1; `photo_collections_updated` |
| `DELETE /api/collection-folders/:id` | Mappa törlése | a mappában lévő kollekciók összes fotója, ha a kollekció folder értéke NULL-ra változik | Fotónként +1; `photo_collections_updated` |

A mappanév a Sidecar v1-ben beágyazott kollekcióadatként szerepel. Emiatt a mappa átnevezése akkor is metaadat-változás, ha a fotóhoz rendelt kollekció ID-ja nem változik.

## 5. Kategóriavégpontok

| Végpont | Művelet | Érintett fotók | Javasolt revízió/esemény |
|---|---|---|---|
| `POST /api/categories` | Kategória létrehozása | nincs | Nincs fotórevízió |
| `PATCH /api/categories/:id` | Kategórianév módosítása | minden fotó, amely ezt a kategóriát használja | Fotónként +1; `photo_metadata_updated` |
| `DELETE /api/categories/:id` | Kategória törlése | minden érintett fotó, amelynek kategóriája törléskor NULL-ra áll | Fotónként +1; `photo_metadata_updated` |

A Sidecar v1 a kategória ID-ja mellett annak nevét is tartalmazza. Ezért a kategória átnevezése minden hozzárendelt fotó sidecarját módosítja, nem elegendő csak egy `category_updated` entitásesemény.

A törlésnél ellenőrizni kell a tényleges idegenkulcs-viselkedést és a fotók kategóriamezőjének eredményét. Csak azokat a fotókat kell revíziózni, amelyek exportált kategóriaértéke ténylegesen megváltozik.

## 6. Egyéb végpontok és kizárások

- `GET` végpontok: nem változtatják a sidecart, ezért nem írnak változásnapló-eseményt.
- `POST /auth/login`, `POST /auth/logout`: hitelesítési műveletek, nem fotómetaadatok.
- `POST /api/photos/:id/restore`: külön Sync-életciklus esemény, de nem metaadat-revízió.
- Thumbnail/preview/content olvasó végpontok: nem módosítanak metaadatot.
- Végleges törlés és lomtárürítés: tartós tombstone eseményt igényel, mert a fotórekord megszűnik.
- AI- és EXIF-feldolgozó háttérműveletek: ha a sidecarban szereplő AI-leírást, indexelési időt vagy normalizált EXIF/GPS adatot módosítják, ugyanúgy revíziót és eseményt kell írniuk. A most vizsgált API-részben ezekhez nem azonosítható külön nyilvános módosító endpoint; a jövőbeli feldolgozókat is be kell kötni.
- Crop: a Sidecar v1-ből jelenleg kizárt, ezért a crop-adat változása nem generál v1 sidecar-revíziót.

## 7. Javasolt eseménytaxonómia

A fotóhoz kötött események minimális készlete:

| Esemény | Mikor |
|---|---|
| `photo_created` | Új fotórekord és alap-hozzárendelés létrejött |
| `photo_metadata_updated` | Fotómező, kategória, címke-megjelenítéshez kapcsolódó mező vagy EXIF megváltozott |
| `photo_tags_updated` | A címke-hozzárendelések változtak |
| `photo_collections_updated` | Közvetlen kollekciótagság, kollekciónév vagy mappanév változott |
| `photo_trashed` | Fotó a PicPocket lomtárába került |
| `photo_restored` | Fotó visszakerült az aktív archívumba |
| `photo_permanently_deleted` | Fotó véglegesen törölve; tartós tombstone szükséges |
| `photo_original_storage_updated` | Az eredeti R2-tárolási állapota változott; nem növeli a metaadat-revíziót |

Egy művelet több eseményt is generálhat, ha több külön szemantikai változás történt. A kliens feldolgozáskor fotóazonosító alapján összevonhatja az eseményeket, majd az aktuális sidecar-pillanatképet kéri le.

## 8. Tranzakciós mintázat

Egy fotó-metaadat módosítás tervezett sorrendje:

1. Ellenőrizni a tulajdonost és a fotó aktuális állapotát.
2. Lekérni vagy kiszámítani a változás előtti releváns értékeket.
3. Módosítani a fotó- és kapcsolódó rekordokat.
4. Csak akkor növelni a `metadata_revision` értéket, ha a Sidecar v1 tényleges tartalma változott.
5. Ugyanabban a D1 batch-ben beszúrni a megfelelő `sync_changes` eseményt vagy eseményeket.
6. A tranzakció eredménye alapján válaszolni.

Tömeges műveletnél minden feldolgozási csoporton belül az adatváltozás, revíziónövelés és eseménybeszúrás együtt történjen. A kurzor csak a teljes csoport sikeres helyi feldolgozása után léphet tovább.

Kollekció-, mappa- és kategórianév változásánál előbb meg kell határozni az érintett fotók listáját, majd a kapcsolódó entitásmódosítást és a fotórevíziókat konzisztensen kell kezelni. Nagy elemszámnál feladatállapot szükséges; a változásnapló nem maradhat részben feldolgozott, és nem jelezhet befejezett frissítést idő előtt.

## 9. Feltárásból adódó technikai megjegyzések

1. A fotómetaadat PATCH jelenleg nem tranzakciós egység: több külön D1-kérésből áll.
2. A kollekció- és mappanév-változások több fotót érinthetnek, ezeket nem lehet kizárólag a fotó végpontokban kezelni.
3. A kategórianév változása is érinti a Sidecar v1-et, mert a sidecar az ID mellett a nevet is exportálja.
4. A végleges törlési végpontok R2-törlést végeznek, majd törlik a D1-rekordot. A Sync számára szükséges tombstone-t a rekord törlése előtt vagy ugyanazon tranzakció részeként kell tartósítani.
5. A bulk végpontok 100-as csoportokban dolgoznak; a revízió és az események feldolgozását is ehhez kell igazítani.
6. A feltárt kód az API régi és új kollekció-hozzárendelési tábláit is használja. A migráció véglegesítése előtt a táblák szerepét és a tényleges sidecar-lekérdezés forrását egységesen rögzíteni kell.

## 10. Megvalósítás előtti ellenőrzőlista

- [ ] Minden sidecar mezőnek van forrása és módosító művelete.
- [ ] Minden sidecar-t érintő API- és háttérművelet szerepel az eseménytérképen.
- [ ] A kategória-, kollekció- és mappanév változása az összes érintett fotót frissíti.
- [ ] Az azonos érték újramentése nem növeli feleslegesen a revíziót.
- [ ] A fotó PATCH adat- és címkemódosításai atomiak.
- [ ] A bulk műveletek revíziói és eseményei batch-enként konzisztensek.
- [ ] A lomtár és visszaállítás külön életciklus-esemény.
- [ ] A végleges törléshez tartós tombstone tartozik.
- [ ] A tárolási állapot változása nem növeli a metaadat-revíziót.
- [ ] Az EXIF/GPS és AI feldolgozók is naplózzák a sidecar-változásokat.
- [ ] A kollekció- és mappamódosítás nagy elemszámú feldolgozása újrafuttatható.

## 11. Következő fejlesztési határ

A feltérképezés után külön implementációs feladatként lehet:
1. a változásnapló és revízió D1-migrációját elkészíteni;
2. közös helper/réteg bevezetését megtervezni a fotó-metaadat módosításokhoz;
3. a fotó PATCH és címke-módosítás tranzakcióssá tételét elvégezni;
4. a kategória-, kollekció- és mappamódosítások tömeges revíziózását megvalósítani;
5. a tombstone megőrzését bevezetni.

A jelen dokumentum kizárólag a műveletek feltérképezése. Kód, adatbázis, Sync kliens és felhasználói felület nem változott.


## 12. Megvalósítási állapot — Sync foundation

A `migrations/0008_sync_foundation.sql` migráció a fenti eseménykezelés alapját D1-triggerként valósítja meg. Ennek előnye, hogy az esemény és a metaadat-revízió az API-végponttól függetlenül, ugyanabban a D1-műveletben keletkezik. Így a meglévő egyedi és tömeges API-végpontok is automatikusan lefedhetők.

A triggeres lefedettség:
- fotó létrehozása és a Sidecar v1 scalar mezőinek változása;
- címke-hozzárendelés, címke törlése és címkenév-változás;
- kategórianév-változás és kategória törlése miatti leválasztás;
- közvetlen kollekció-hozzárendelés hozzáadása/eltávolítása;
- kollekció címének/mappájának változása;
- mappanév-változás és mappatörlés miatti leválasztás;
- lomtár, visszaállítás, végleges törlés és eredeti tárolási státusz változása.

Az API-ban létrejött:
- `GET /api/sync/changes?after=<change_id>&limit=<1..500>` — lapozott változáslista;
- `GET /api/sync/photos/:id/sidecar` — Sidecar v1 pillanatkép.

A két végpont a jelenlegi webes session-hitelesítést használja. Eszköztokenes hitelesítés, párosítás, visszaigazolás és R2-eredeti törlés még nem része ennek a commit-sorozatnak.

**Fontos migrációs korlát:** a `photos.object_key` nullable-vé alakítása nincs benne a `0008` migrációban. A jelenlegi D1-séma biztonságos táblarebuildje külön migrációt igényel; az eredeti R2-objektum törlését addig nem szabad implementálni. A jelenlegi kulcsérték megőrizhető, miközben a tárolási státusz külön jelzi, hogy az R2-objektum már nem létezik.

A migrációt és az API-t még nem futtattuk éles D1-en, és Worker deploy sem történt.
