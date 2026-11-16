# PicPocket Sync — jelenlegi API és sidecar-leképezés

**Állapot:** kódfeltárás a `main` ág alapján, 2026-11-13  
**Cél:** a jelenlegi API, D1-adatmodell és webes kliens összevetése a PicPocket Sync tervével.  
**Hatókör:** feltérképezés és hiánylista. Ez a dokumentum nem módosítja az alkalmazás működését.

## 1. Vizsgált források

| Fájl | Vizsgált szerep |
|---|---|
| `apps/api/src/index.ts` | Hono API, hitelesítés, R2- és D1-műveletek |
| `apps/web/src/pages/index.astro` | Galéria, fotó részletes nézete, feltöltés és kliensoldali API-hívások |
| `apps/web/src/pages/admin.astro` | Adminisztráció és lomtár kezelése |
| `migrations/0001_initial.sql` | Alap D1-séma |
| `migrations/0005_photo_flags_and_color_labels.sql` | Flag és színcímke |
| `migrations/0006_collection_photo_assignments.sql` | Közvetlen kollekció-hozzárendelés |
| `migrations/0007_collection_folders.sql` | Kollekciómappák |
| `packages/shared/src/index.ts` | Megosztott TypeScript-típusok |

A GitHubon vizsgált API-fájl blob SHA-ja: `cf1ed157e3f13ec88af5750aad4810ba3c77a7f1`.  
A webes belépőoldal blob SHA-ja: `caf3563e200b48552fbf3e9670e8abac1042c8d1`.

## 2. Jelenlegi működési modell

- Egyetlen rögzített tulajdonosi fiók van: `owner`.
- Az API minden `/api/*` végpontot a `picpocket_session` HttpOnly, Secure, SameSite=Strict cookie-val véd.
- A munkamenet 7 napos; a belépés PBKDF2-SHA-256 jelszóellenőrzést, a munkamenet HMAC-SHA-256 aláírást használ.
- A böngésző a saját domainen keresztül, `/backend/api` útvonalon éri el a Workert.
- Az eredeti JPG privát R2 objektumként, a thumbnail és preview külön R2 objektumként tárolódik.
- Feltöltéskor az API SHA-256 hash-t és EXIF-adatokat számít, majd D1-rekordot hoz létre.
- Az eredeti feltöltési korlátja 25 MB.
- A galéria 60 fotós oldalakat tölt be, offset alapú lapozással.

**Következtetés:** a jelenlegi rendszerben nincs helyi tárolási állapot, eszközregisztráció, Sync-token, változásnapló, metaadat-revízió vagy helyi letöltés-visszaigazolás.

## 3. Jelenlegi API-végpontok

Minden `/api/*` végpont hitelesített munkamenetet igényel, kivéve az alábbi külön felsorolt autentikációs és health végpontokat.

### 3.1 Hitelesítés és állapot

| Metódus és útvonal | Funkció | Sync szempont |
|---|---|---|
| `GET /` | API név és verzió | Nincs |
| `GET /health` | Worker állapot | Nincs |
| `GET /health/db` | D1-kapcsolat ellenőrzése | Nincs |
| `POST /auth/login` | Jelszavas belépés, session cookie | A Sync nem használhatja |
| `POST /auth/logout` | Session törlése | A Sync nem használhatja |
| `GET /auth/me` | Munkamenet ellenőrzése | A Sync eszköztokenje külön hitelesítés legyen |

### 3.2 Fotók és fájlkiszolgálás

| Metódus és útvonal | Bemenet / lekérdezés | Válasz / hatás | Sidecar- és Sync-jelentőség |
|---|---|---|---|
| `POST /api/photos` | multipart: `file`, opcionális `thumbnail`, `preview` | `{ok, photo:{id,filename,file_size,sha256,processing_status}}` | Új fotó; jelenleg mindig R2-eredetit hoz létre és Beérkezett kollekcióba teszi |
| `GET /api/gallery` | `q`, `collectionId`, `categoryId`, `sort`, `offset`, `idsOnly` | `photos`, `total`, `limit`, `offset`, `hasMore` | A galéria listája; a SELECT jelenleg nem ad vissza tárolási státuszt |
| `GET /api/photos/:id` | Fotóazonosító | `photo`, `tags`, `collections` | Részletes metaadat; jelenleg az `object_key` kötelezőnek tekintett |
| `GET /api/photos/:id/thumbnail` | Fotóazonosító | JPEG stream | `COALESCE(thumbnail_object_key, object_key)`; thumbnail hiányában az eredetit szolgálja ki |
| `GET /api/photos/:id/preview` | Fotóazonosító | JPEG stream | A `preview/owner/:id.jpg` R2 kulcsot olvassa |
| `GET /api/photos/:id/content` | Opcionális `download=1` | Eredeti JPEG stream vagy letöltés | Közvetlenül az R2 `object_key` mezőjét használja; Sync után módosítandó |
| `DELETE /api/photos/:id` | Fotóazonosító | `{ok:true}` | Lomtárba teszi, R2 objektumokat megtartja |
| `GET /api/trash` | Nincs | Legfeljebb 200 lomtárelem | A SELECT nem ad tárolási státuszt |
| `POST /api/photos/:id/restore` | Fotóazonosító | `{ok:true}` | Visszaállítja a `deleted_at` mezőt |
| `DELETE /api/photos/:id/permanent` | Fotóazonosító | `{ok:true}` | Eredeti, thumbnail és preview törlése, majd D1-rekord törlése |
| `DELETE /api/trash` | Nincs | `{ok:true,deleted}` | Minden lomtárbeli R2-változat és D1-rekord törlése |

A fotófeltöltés az R2-objektumokat a D1-batch előtt írja meg. D1-hiba esetén az API megpróbálja törölni a már feltöltött R2-objektumokat.

### 3.3 Fotómetaadatok

| Metódus és útvonal | Módosított / olvasott adat |
|---|---|
| `PATCH /api/photos/:id` | cím, leírás, értékelés, user címkék, flag és színcímke |
| `PATCH /api/photos/:id/category` | kategória-hozzárendelés |
| `PATCH /api/bulk/photos/category` | több fotó kategóriája |
| `POST /api/bulk/photos/trash` | több fotó lomtárba helyezése |
| `PATCH /api/photos/:id/rating` | értékelés |
| `PATCH /api/photos/:id/labels` | flag és színcímke |

A `PATCH /api/photos/:id` a user címkéket a `photo_tags` táblában újraépíti. Az AI címkéket külön `source='ai'` értékkel kezeli, és nem törli őket.

### 3.4 Kategóriák

| Metódus és útvonal | Funkció |
|---|---|
| `GET /api/categories` | Kategóriák listája |
| `POST /api/categories` | Kategória létrehozása |
| `PATCH /api/categories/:id` | Kategória átnevezése |
| `DELETE /api/categories/:id` | Kategória törlése; a fotókon a hivatkozás NULL-ra áll |

A kategória a sidecarban jelenleg `category_id` mezőként szerepel a megosztott típusban. A végleges sidecarban az ID mellett a kategórianév exportálása is mérlegelendő, ha a helyi archívumnak önmagában is olvashatónak kell lennie.

### 3.5 Kollekciók és mappák

| Metódus és útvonal | Funkció | Sidecar-hatás |
|---|---|---|
| `GET /api/collection-folders` | Mappák listája | Nincs közvetlen |
| `POST /api/collection-folders` | Mappa létrehozása | Nincs közvetlen |
| `PATCH /api/collection-folders/:id` | Mappa átnevezése | A mappanév sidecarban való szerepeltetése esetén érintett fotók |
| `DELETE /api/collection-folders/:id` | Mappa törlése | A kollekciók `folder_id` értéke NULL-ra áll |
| `GET /api/collections` | Kollekciók listája és fotószám | Sidecar adatforrás |
| `POST /api/collections` | Kollekció létrehozása | Önmagában nem módosít fotó-hozzárendelést |
| `PATCH /api/collections/:id` | Kollekció neve, leírása, mappája | Minden érintett fotó sidecarját frissíteni kell, ha a kollekció adatai exportálódnak |
| `DELETE /api/collections/:id` | Kollekció törlése, fotók Beérkezettbe helyezése szükség esetén | Érintett fotók sidecarja módosul |
| `POST /api/collections/:id/photos` | Egy fotó hozzárendelése | Az érintett fotó sidecarja módosul |
| `POST /api/bulk/collections/:id/photos` | Tömeges hozzárendelés | Minden érintett fotó sidecarja módosul |
| `DELETE /api/collections/:id/photos/:photoId` | Fotó eltávolítása kollekcióból | Az érintett fotó sidecarja módosul |

A kollekciók közvetlen tagságát a `collection_photo_assignments` tárolja; a `collection_photos` a galériában használt tagsági/listázási kapcsolatot is tartalmazza. Sidecar-exportnál a közvetlen hozzárendeléseket kell kanonikusnak tekinteni, és a Beérkezett rendszerkollekciót külön kezelni.

### 3.6 Jelenlegi végpontok összesítése

A jelenlegi API-ban 38 route-találat van, ebből 32 a `/api/*` üzleti végpontok közé tartozik. A Sync-hez jelenleg nincs dedikált végpont.

## 4. D1-adatmodell és sidecar-mezőleképezés

### 4.1 Jelenlegi fotórekord

A `0001_initial.sql` alapján a `photos` fő mezői:

| D1 mező | Sidecar mező | Megjegyzés |
|---|---|---|
| `id` | `photo.id` | Stabil azonosító |
| `original_filename` | `photo.originalFilename` | Eredeti fájlnév |
| `object_key` | — | Belső R2-kulcs; nem sidecar-adat |
| `sha256` | `photo.sha256` | Eredeti fájl ellenőrzőösszege |
| `mime_type` | `photo.mimeType` | Jelenleg JPEG |
| `file_size` | `photo.fileSize` | Eredeti méret |
| `width`, `height` | `photo.width`, `photo.height` | Képméret |
| `taken_at` | `photo.takenAt` | EXIF-ből normalizált dátum |
| `uploaded_at` | `photo.uploadedAt` | Feltöltési dátum |
| `title` | `metadata.title` | Felhasználói adat |
| `description` | `metadata.description` | Felhasználói adat |
| `rating` | `metadata.rating` | 0–5 |
| `category_id` | `metadata.category.id` | Jelenlegi shared típusban csak ID |
| `exif_json` | `exif` | Nyers EXIF JSON; érzékeny mezőket is tartalmazhat |
| `camera_make` | `exif.cameraMake` | Külön normalizált mező |
| `camera_model` | `exif.cameraModel` | Külön normalizált mező |
| `lens_model` | `exif.lensModel` | Külön normalizált mező |
| `focal_length` | `exif.focalLength` | mm |
| `aperture` | `exif.aperture` | Rekeszérték |
| `shutter_speed` | `exif.shutterSpeed` | Másodperc |
| `iso` | `exif.iso` | ISO |
| `flag_status` | `metadata.flagStatus` | A 0005-ös migrációból |
| `color_label` | `metadata.colorLabel` | A 0005-ös migrációból |
| `deleted_at` | `lifecycle` | Aktív/lomtár állapot; ne keveredjen a tárolási állapottal |
| `processing_status` | opcionális feldolgozási mező | Nem tárolási állapot |

### 4.2 Kapcsolt táblák

| Tábla | Sidecar tartalom |
|---|---|
| `photo_tags` + `tags` | címke ID, név, forrás (`user` / `ai`) |
| `collection_photo_assignments` + `collections` | közvetlen kollekció ID, név, mappa ID és név |
| `photo_crops` | jelenleg nincs hozzá API-route a feltárt API-ban; a sidecarba csak a crop-export szerződés véglegesítése után kerüljön |
| `categories` | kategória ID és név |
| `collection_folders` | kollekciómappa ID és név |

### 4.3 Jelenlegi megosztott típusok

A `packages/shared/src/index.ts` jelenlegi `PhotoSidecar` típusa tartalmazza a séma verziót, fotóazonosítót, fájlnevet, hash-t, MIME-típust, fájlméretet, méreteket, dátumokat, címet, leírást, értékelést, kategória ID-t, címkéket és opcionális AI adatokat.

A típus jelenleg nem tartalmazza:
- flag státusz és színcímke mezőket;
- kollekció-hozzárendeléseket;
- teljes EXIF struktúrát;
- crop-beállításokat;
- metaadat-revíziót;
- tárolási állapotot vagy helyi fájlútvonalat.

A helyi fájlútvonal és a helyi tárolási állapot ne kerüljön a felhőből exportált sidecarba. Ezek a Windows kliens saját SQLite-adatbázisába tartoznak. A felhőbeli eredeti tárolási állapotot az API-válasz adja vissza.

## 5. A webes felület jelenlegi viselkedése

### Galéria

Az `apps/web/src/pages/index.astro` a `GET /backend/api/gallery` végpontot hívja. A galériakártya a következő adatokat használja:
- fájlnév és cím;
- thumbnail URL;
- értékelés;
- flag és színcímke;
- kijelölési állapot;
- lomtárba helyezés.

A kártya jelenleg nem jelenít meg tárolási helyet. A galéria API SELECT mezőlistájába fel kell venni az új tárolási státuszt, majd a kártyán kis jelzést kell megjeleníteni.

### Részletes nézet

A részletes nézet előbb a preview végpontot tölti be, és hiba esetén az eredeti content végpontra vált. A letöltés gomb szintén a content végpontot használja.

Sync után ez a fallback nem maradhat változatlan: ha az eredeti már nincs R2-ben, a preview továbbra is megjelenhet, de az eredeti letöltésnek jeleznie kell, hogy az eredeti a helyi archívumban található. A weboldal nem tudja közvetlenül elérni a PC helyi fájlrendszerét.

A részletes nézet metaadatait a `GET /api/photos/:id` adja. Itt is vissza kell adni a tárolási állapotot.

## 6. Tárolási állapot: javasolt API-szerződés

A már rögzített állapotgép:

| D1 érték | Galéria/részletes nézet felirata | Jelentés |
|---|---|---|
| `cloud_pending` | Online | Eredeti JPG az R2-ben |
| `local_verified` | Helyben | Helyi fájl hash-ellenőrzése sikeres; R2-eredeti még lehet |
| `delete_pending` | Helyi – felhő törlése folyamatban | Helyi példány ellenőrzött; R2-törlés függőben |
| `cloud_deleted` | Helyben | R2-eredeti törölve; helyi példány az elsődleges |

A `local_verified` és `delete_pending` állapotnál a felület ne állítsa, hogy az R2-példány már törölve van. A részletes nézetben az állapot pontos szöveggel szerepeljen.

### Javasolt JSON mező

A galéria- és részletes fotóobjektum tartalmazzon:

```json
{
  "originalStorageStatus": "cloud_pending"
}
```

A mező nem helyettesíti az `object_key` tényleges jelenlétének ellenőrzését. Az API minden fájlműveletnél az állapotot és az objektumkulcsot együtt kezelje.

## 7. Sidecar v1 javasolt leképezési struktúra

A jelenlegi D1-ből és kapcsolt táblákból generált teljes pillanatkép javasolt alakja:

```json
{
  "schemaVersion": 1,
  "photo": {
    "id": "photo-id",
    "originalFilename": "IMG_1234.jpg",
    "mimeType": "image/jpeg",
    "fileSize": 4821930,
    "sha256": "lowercase-hex-sha256",
    "width": 6000,
    "height": 4000,
    "takenAt": "2026-11-12T14:32:10",
    "uploadedAt": "2026-11-13T08:15:00Z"
  },
  "metadata": {
    "title": "",
    "description": "",
    "rating": 4,
    "category": null,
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
    "iso": 400
  },
  "sync": {
    "metadataRevision": 1,
    "exportedAt": "2026-11-13T08:20:00Z"
  }
}
```

Ez tervezett exportformátum, nem a jelenlegi API válasza. Az EXIF nyers JSON és a normalizált mezők közül a végleges formátumban egyetlen konzisztens szabályt kell választani. GPS és egyéb érzékeny EXIF adatok exportja legyen tudatosan szabályozott.

## 8. A Sync megvalósításához szükséges hiányzó API-képességek

| Hiányzó képesség | Javasolt művelet | Megjegyzés |
|---|---|---|
| Eszközpárosítás | egyszer használatos párosító kód beváltása | Webes, hitelesített felületen indítva |
| Eszköz-token | eszköztoken létrehozás, ellenőrzés, visszavonás | D1-ben csak token hash |
| Változáslista | lapozható `change_id` kurzor | Metaadat-, kollekció- és életciklus-események |
| Teljes metaadat-pillanatkép | fotó sidecar lekérése | Revízióval |
| Eredeti letöltés | ellenőrzött, hitelesített letöltés | Csak ha az eredeti még R2-ben van |
| Helyi visszaigazolás | photo ID + SHA-256 + fájlméret + revízió | Csak végleges helyre írás után |
| R2 törlés | visszaigazolás utáni állapotgép | Újrapróbálható, idempotens |
| Teljes leltár | teljes Sync-állapot újraépítése | Kurzorvesztés esetén |
| Helyi lomtár visszatöltése | eredeti + sidecar feltöltése | Meglévő rekord visszaállítása vagy újraimport |
| Sync státusz | eszköz és utolsó szinkron állapot lekérése | Webes admin felülethez |

## 9. Meglévő kódon szükséges változtatások

### D1

1. A `photos.object_key` jelenlegi `NOT NULL UNIQUE` korlátozását kezelni kell, mert R2-eredeti törlése után a fotórekord megmarad.
2. Tárolási állapot, helyi ellenőrzés ideje és hash-e, R2-törlési állapot és hiba mezők bevezetése.
3. `sync_devices`, `sync_changes`, `sync_receipts` táblák.
4. `metadata_revision` és tranzakcióbiztos változásnaplózás.

### API-módosítási pontok

A következő meglévő végpontok sidecar-változást okozhatnak, ezért változásnaplózandók:
- fotó feltöltés;
- fotó metaadat mentés;
- kategória módosítása és tömeges módosítása;
- értékelés és flag/színcímke módosítása;
- fotó lomtárba helyezése és visszaállítása;
- kollekció létrehozása, átnevezése, törlése;
- kollekcióhoz rendelés és eltávolítás, egyedi és tömeges változatban;
- kollekciómappa átnevezése vagy törlése, ha a sidecar tartalmazza a mappanevet.

A kategória- és fotómetaadat-módosítások több külön SQL-műveletet használnak. A sidecar-revízió, az adatváltozás és a változásnapló-bejegyzés egységes tranzakciós határát meg kell tervezni. A jelenlegi több egymást követő D1-hívás nem biztosítja ezt automatikusan.

### Fájlkiszolgálás

- A thumbnail endpoint jelenleg az eredeti JPG-re esik vissza, ha nincs thumbnail. Ez a Sync után hibás lehet, mert az eredeti R2-kulcs NULL lesz. Archivált fotónál kötelező legyen a thumbnail vagy külön hiányállapot.
- A preview endpoint már külön preview objektumot olvas; ez megtartható.
- A content endpoint jelenleg mindig R2-ből próbálja kiszolgálni az eredetit. Ha az eredeti helyben van, az API adjon egyértelmű választ, például `original_not_in_cloud`, és a webes UI ne kínáljon működőnek látszó felhőletöltést.
- A lomtár egyedi és tömeges végleges ürítése jelenleg az eredetit, a thumbnailt és a preview-t is törli. A jövőbeli szabály szerint a felhő lomtár ürítése csak a még meglévő R2-objektumokat törölheti; a helyi archívumra nem adhat törlési utasítást.

### Webes felület

- A `GET /api/gallery` mezőlistájába kerüljön be az `original_storage_status` vagy annak stabil API-nevű megfelelője.
- A `GET /api/photos/:id` ugyanezt adja vissza.
- A galériakártya jelenítse meg az Online / Helyben jelzést.
- A részletes nézet mutassa a pontosabb állapotot és azt, hogy a helyi példány nem jelent NAS-mentést.
- A galéria kapjon Online / Helyben szűrőt.
- A letöltés gomb csak akkor legyen aktív, ha az eredeti online elérhető; helyi állapotnál mutasson tájékoztatást.

## 10. Fontos ellentmondások és kockázatok

1. **A korábbi termékspecifikáció szerint a felhő az elsődleges tároló és a backup nem töröl felhőobjektumot.** Az új Sync-terv ezzel szemben az ellenőrzött helyi mentés után törli az R2-eredetit. A termékspecifikációt és architektúra-dokumentumot később össze kell hangolni.
2. **A jelenlegi API törlési útvonalai feltételezik, hogy az `object_key` mindig létezik.** A nullable mező bevezetése után minden SQL- és R2-műveletet felül kell vizsgálni.
3. **A thumbnail fallback az eredeti JPG-re nem maradhat változatlan.** Az eredeti R2-törlése után csak a külön thumbnail objektum garantálható.
4. **A részletes nézet eredeti fallbackje és letöltése R2-függő.** Helyi állapotban a böngésző nem tudja megnyitni a PC archívumát.
5. **A kollekció- és mappamódosítások több fotó sidecarját is érinthetik.** Ezeket nem lehet csak a fotó PATCH útvonalon naplózni.
6. **A crop tábla létezik, de a feltárt API-ban nincs crop CRUD-végpont.** El kell dönteni, hogy a crop a sidecar első verziójának része-e.
7. **A jelenlegi `PhotoSidecar` shared típus nem egyezik a korábban tervezett camelCase beágyazott struktúrával.** A Sync API és a Windows kliens előtt egyetlen kanonikus sémát kell rögzíteni.
8. **A jelenlegi felhasználói modell egyetlen `owner` fiókra épül.** A Sync eszközregisztrációt is ehhez a modellhez kell illeszteni; a többfelhasználós általánosítás nem része az első megvalósításnak.

## 11. Javasolt megvalósítási sorrend

1. A sidecar v1 véglegesítése a jelenlegi tényleges D1-mezők alapján.
2. A tárolási állapot mezők és D1-migráció megtervezése, beleértve az `object_key` nullable átalakítását.
3. A jelenlegi API módosító végpontjainak tranzakciós és változásnaplózási tervének elkészítése.
4. Sidecar-export lekérdezés és típus bevezetése.
5. Sync hitelesítés és eszközpárosítás.
6. Változáslista és teljes leltár.
7. Eredeti letöltés, SHA-256 visszaigazolás és R2-törlési állapotgép.
8. Galéria és részletes nézet tárolási státuszának megjelenítése.
9. Windows Sync kliens.
10. Lomtar, visszatöltés és helyreállítási tesztek.

**Végrehajtási korlát:** ez a dokumentum kizárólag a jelenlegi kód feltérképezése és a fejlesztési hiányok rögzítése. Alkalmazáskód, D1-séma és deploy nem változott.

## 12. Eszközpárosítás és eszközhitelesítés – megvalósítva

**Megvalósítási állapot:** API-kód commit: `4c4b23118f4896732c43917f9d0c7a58127ee28d`; D1-migráció: `0010_sync_pairing_codes.sql`.

### Végpontok

| Metódus és útvonal | Hitelesítés | Funkció |
|---|---|---|
| `POST /api/sync-admin/pairing-code` | Böngészős session | 10 percig érvényes, egyszer használatos párosítókód létrehozása |
| `POST /sync/pair` | Párosítókód | Eszköz regisztrálása és egyszer megjelenő eszköztoken kiadása |
| `GET /api/sync-admin/devices` | Böngészős session | Regisztrált eszközök listája |
| `POST /api/sync-admin/devices/:id/revoke` | Böngészős session | Eszköztoken azonnali visszavonása |
| `GET /api/sync/changes` | Bearer eszköztoken | Változáslista |
| `GET /api/sync/photos/:id/sidecar` | Bearer eszköztoken | Sidecar pillanatkép |

### Token- és kódkezelés

- A párosítókód 96 bitnyi véletlen adatot tartalmaz, 10 percig használható fel, és csak egyszer váltható be.
- A D1 a párosítókód SHA-256 hash-ét tárolja.
- A kiadott eszköztoken 256 bitnyi véletlen adatot tartalmaz; a nyers token csak a párosítás válaszában jelenik meg.
- A D1 kizárólag az eszköztoken SHA-256 hash-ét tárolja.
- A Sync-végpontok a `Authorization: Bearer ppd_…` fejlécet várják. Böngészős cookie nem jogosít hozzáférésre.
- A normál `/api/*` végpontok továbbra is a böngészős sessiont használják.
- A felhasználónkénti egy aktív eszköz korlátozását a `sync_devices` részleges egyedi indexe érvényesíti.
- Az eszköz visszavonása után a korábbi token a következő kérésnél már nem fogadható el.
- A párosítási kód generálása és az eszközlista/visszavonás jelenleg API-végpont; külön webes adminfelület még nincs hozzá.

**Korlát:** a Windows kliens még nem készült el, és a tokent még nem tárolja a Windows Credential Manager. A változáslista és sidecar API most már eszköztokenes, de az eredeti fájl letöltése, helyi SHA-256 visszaigazolása és R2-törlési folyamat külön fejlesztési lépés.

