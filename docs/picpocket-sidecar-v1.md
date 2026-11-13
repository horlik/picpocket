# PicPocket sidecar JSON v1

**Állapot:** specifikáció, implementáció előtt rögzített szerződés  
**Hatókör:** a PicPocket felhőből a Windows Sync által exportált JPG-mellékfájl  
**Forrásigazság:** a felhőbeli D1-adatmodell. A sidecar ennek exportált pillanatképe, nem önállóan szerkeszthető adatforrás.

Ez a dokumentum nem módosítja az alkalmazás működését, a D1-sémát vagy az API-t.

## 1. Alapelvek

1. A sidecar UTF-8 kódolású JSON-fájl, a JPG-vel azonos könyvtárban és azonos alapnévvel.
2. A fájlnév például `IMG_1234.jpg` és `IMG_1234.json`.
3. A JSON mezőnevek mindenhol `camelCase` formátumúak.
4. A séma verziója (`schemaVersion`) a JSON szerkezetét, a `metadataRevision` a fotó felhőbeli metaadatainak verzióját jelöli. A kettő nem helyettesíti egymást.
5. A Sync a sidecart a felhő aktuális állapotából állítja elő. Helyi kézi módosítás nem kerül vissza a felhőbe; a következő metaadat-szinkron a felhőből generált példányt írja ki.
6. A sidecar nem tartalmaz helyi elérési utat, eszközazonosítót, helyi szinkronállapotot vagy R2-tárolási állapotot. Ezek a kliens helyi adatbázisába, illetve a Sync API válaszába tartoznak.
7. A sidecar nem tartalmaz hitelesítési adatot, tokent, R2-kulcsot vagy belső objektumtár-útvonalat.

## 2. Kanonikus v1 JSON

Az alábbi példa a teljes v1 alakot mutatja. A mezők értékei szemléltetők; az opcionális EXIF- és AI-adatok hiányozhatnak.

```json
{
  "schemaVersion": 1,
  "photo": {
    "id": "photo-id",
    "originalFilename": "IMG_1234.jpg",
    "mimeType": "image/jpeg",
    "fileSize": 4821930,
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    "width": 6000,
    "height": 4000,
    "takenAt": "2026-11-12T14:32:10",
    "uploadedAt": "2026-11-13T08:15:00.000Z"
  },
  "metadata": {
    "title": "",
    "description": "",
    "rating": 4,
    "category": {
      "id": "category-id",
      "name": "Tájkép"
    },
    "flagStatus": "picked",
    "colorLabel": "green",
    "tags": [
      {
        "id": "tag-id",
        "name": "Dunakanyar",
        "source": "user"
      },
      {
        "id": "ai-tag-id",
        "name": "folyó",
        "source": "ai"
      }
    ],
    "collections": [
      {
        "id": "collection-id",
        "title": "Vác",
        "folder": {
          "id": "folder-id",
          "title": "Helyszínek"
        }
      }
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
    "gps": {
      "latitude": 47.78,
      "longitude": 19.13,
      "altitude": 112.5
    }
  },
  "ai": {
    "description": "Folyóparti város látképe.",
    "indexedAt": "2026-11-13T08:18:00.000Z"
  },
  "sync": {
    "metadataRevision": 12,
    "exportedAt": "2026-11-13T08:20:00.000Z"
  }
}
```

## 3. Mezők és típusok

### 3.1 `schemaVersion`

- Kötelező egész szám, v1 esetén `1`.
- A jövőbeli, nem kompatibilis szerkezeti változás új verziót igényel.
- A kliens ismeretlen főverziójú sidecart ne írja át és ne próbálja veszteségesen értelmezni; jelezzen kompatibilitási hibát.

### 3.2 `photo`

| Mező | Típus | Kötelező | Jelentés |
|---|---|---:|---|
| `id` | string | igen | Stabil PicPocket-fotóazonosító |
| `originalFilename` | string | igen | Feltöltött eredeti fájlnév; nem a helyi célfájlnév |
| `mimeType` | string | igen | V1-ben mindig `image/jpeg` |
| `fileSize` | integer | igen | Eredeti JPG mérete bájtban |
| `sha256` | string | igen | Az eredeti JPG SHA-256 hash-e, 64 karakteres kisbetűs hex |
| `width` | integer vagy null | igen | Eredeti kép szélessége pixelben |
| `height` | integer vagy null | igen | Eredeti kép magassága pixelben |
| `takenAt` | string vagy null | igen | EXIF-ből normalizált készítési dátum |
| `uploadedAt` | string | igen | Felhőbeli feltöltés időpontja UTC-ben |

A `takenAt` EXIF-alapú helyi falióra-idő, ha a forrás nem tartalmaz időzóna-információt. Ilyenkor tilos automatikusan `Z` vagy helyi UTC-eltolás hozzáfűzése: az érték `YYYY-MM-DDTHH:mm:ss` alakú, időzóna nélküli dátum-idő. Ha a forrás valódi időzóna-információt tartalmaz, azt ISO-8601 offsettel kell megőrizni. A `takenAt` hiánya JSON `null`, nem üres string.

Az `uploadedAt` mindig UTC, ISO-8601 formában, `Z` végződéssel. A szerver által adott időpontot kell használni.

### 3.3 `metadata`

| Mező | Típus | Kötelező | Jelentés |
|---|---|---:|---|
| `title` | string | igen | Fotócím, üres string megengedett |
| `description` | string | igen | Leírás, üres string megengedett |
| `rating` | integer 0–5 | igen | Értékelés |
| `category` | objektum vagy null | igen | Kategória stabil ID-val és aktuális névvel |
| `flagStatus` | enum | igen | `none`, `picked`, `rejected` |
| `colorLabel` | enum | igen | `none`, `red`, `yellow`, `green`, `blue`, `purple` |
| `tags` | tömb | igen | A fotóhoz rendelt címkék |
| `collections` | tömb | igen | Közvetlen kollekció-hozzárendelések |

A kategória alakja:

```json
{ "id": "category-id", "name": "Tájkép" }
```

Ha nincs kategória, az érték `null`. A kategórianév pillanatfelvétel, az ID az elsődleges hivatkozás.

A címke alakja:

```json
{ "id": "tag-id", "name": "Dunakanyar", "source": "user" }
```

A `source` értéke kizárólag `user` vagy `ai`. Az azonos nevű, de eltérő ID-jú címkéket külön elemként kell kezelni. A címkék sorrendje nem jelent prioritást; exportnál stabil, ID szerinti növekvő rendezés javasolt.

A kollekció alakja:

```json
{
  "id": "collection-id",
  "title": "Vác",
  "folder": { "id": "folder-id", "title": "Helyszínek" }
}
```

A `folder` értéke `null`, ha a kollekció nincs mappában. A tömb kizárólag a fotó közvetlen kollekció-hozzárendeléseit tartalmazza, nem az örökölt vagy számított tagságokat. A rendszerkollekció, például a Beérkezett, nem kerül a `collections` tömbbe: az alkalmazás munkafolyamat-állapota, nem felhasználói kollekció-hozzárendelés. A kollekció- és mappanevek a pillanatkori neveket őrzik meg, az ID-k biztosítják az azonosítást.

A kollekciók sorrendje nem szemantikus; exportnál stabil, ID szerinti növekvő rendezés javasolt.

### 3.4 `exif`

Az EXIF v1-ben nem a teljes nyers `exif_json` kerül exportálásra, hanem egy engedélyezett, normalizált mezőkészlet:

| Mező | Típus | Jelentés |
|---|---|---|
| `cameraMake` | string vagy null | Gyártó |
| `cameraModel` | string vagy null | Fényképezőgép |
| `lensModel` | string vagy null | Objektív |
| `focalLength` | number vagy null | Gyújtótávolság mm-ben |
| `aperture` | number vagy null | Rekeszérték |
| `shutterSpeed` | number vagy null | Expozíciós idő másodpercben |
| `iso` | integer vagy null | ISO-érzékenység |

Az `exif` objektum opcionális. Ha létezik, a felsorolt mezők mindegyike jelen legyen; az ismeretlen érték `null`. A `gps` alobjektum csak akkor szerepel, ha az eredeti EXIF tényleges GPS-koordinátát tartalmaz. A szélesség és hosszúság decimális fokban, WGS84 koordinátarendszerben tárolandó; a szélesség -90 és +90, a hosszúság -180 és +180 közötti szám. A magasság méterben értendő, és lehet `null`. GPS-helynév vagy automatikusan geokódolt cím nem része a v1-nek.\n\nA GPS-adat a térképes keresés alapja: a rendszer kizárólag az eredeti EXIF-ben szereplő koordinátákat használja helymeghatározásra. Ha egy fotóban nincs GPS, nem kap becsült vagy kézzel megadott koordinátát. Az ilyen fotó helye – ha szükséges – hagyományos felhasználói kulcsszóként/címkeként jelölhető, de ez nem teszi térképen elhelyezhetővé. A nyers EXIF JSON v1-ben nem exportálható; sorozatszám, tulajdonosnév és más, a térképes kereséshez nem szükséges azonosító adat nem exportálható.

### 3.5 `ai`

Az objektum opcionális. Jelenlegi D1-mezők leképezése:

- `description`: a fotóhoz tárolt AI-leírás; string.
- `indexedAt`: az AI-indexelés időpontja; UTC ISO-8601 string vagy `null`.

AI által létrehozott címkék a `metadata.tags` tömbben, `source: "ai"` értékkel szerepelnek. Az AI-leírás és AI-indexelés exportja tájékoztató metaadat; a kliens nem indít új AI-feldolgozást és nem módosítja a felhőbeli indexet.

### 3.6 `sync`

| Mező | Típus | Kötelező | Jelentés |
|---|---|---:|---|
| `metadataRevision` | integer | igen | A fotó teljes exportált metaadat-pillanatképének monoton növekvő revíziója |
| `exportedAt` | string | igen | A pillanatkép előállításának UTC időpontja |

A `metadataRevision` változik minden olyan fotóhoz kapcsolódó módosításkor, amely a sidecar tartalmát érinti, beleértve a címke- és kollekció-hozzárendelést, illetve a sidecarban szereplő kollekció- vagy mappanév változását. Az exportálás önmagában nem növeli a revíziót.

Az `exportedAt` minden exportnál változhat, ezért nem használható annak eldöntésére, hogy a metaadat érdemben módosult-e. Erre a `metadataRevision` szolgál.

## 4. Kifejezetten kizárt adatok

A v1 sidecar nem tartalmazza:

- helyi archívumútvonalat vagy helyi fájlrendszer-metaadatot;
- Sync-eszközazonosítót, tokent, utolsó szinkron időpontot vagy helyi állapotot;
- R2 objektumkulcsot, R2-tárolási státuszt vagy letöltési URL-t;
- nyers EXIF JSON-t és a térképes kereséshez nem szükséges személyes EXIF-azonosítókat (például sorozatszámot, tulajdonosnevet);\n- GPS-koordinátát csak akkor, ha az eredeti EXIF nem tartalmazott ilyen adatot; a valós EXIF GPS-koordináta viszont exportálható az `exif.gps` mezőben;
- crop-beállításokat;
- feldolgozási státuszt;
- thumbnail vagy preview objektumkulcsot.

A crop adatok a `photo_crops` táblában léteznek, de a jelenlegi feltárt API nem biztosít hozzájuk teljes CRUD- és export-szerződést. Ezért a crop nem része a v1-nek. Későbbi verzióban külön, stabil crop-sémával vehető fel.

## 5. TypeScript típusdefiníció

A kanonikus v1 típus a következő:

```ts
export type SidecarFlagStatus = "none" | "picked" | "rejected";

export type SidecarColorLabel =
  | "none"
  | "red"
  | "yellow"
  | "green"
  | "blue"
  | "purple";

export type SidecarTagSource = "user" | "ai";

export interface PicPocketSidecarV1 {
  schemaVersion: 1;
  photo: {
    id: string;
    originalFilename: string;
    mimeType: "image/jpeg";
    fileSize: number;
    sha256: string;
    width: number | null;
    height: number | null;
    takenAt: string | null;
    uploadedAt: string;
  };
  metadata: {
    title: string;
    description: string;
    rating: 0 | 1 | 2 | 3 | 4 | 5;
    category: { id: string; name: string } | null;
    flagStatus: SidecarFlagStatus;
    colorLabel: SidecarColorLabel;
    tags: Array<{
      id: string;
      name: string;
      source: SidecarTagSource;
    }>;
    collections: Array<{
      id: string;
      title: string;
      folder: { id: string; title: string } | null;
    }>;
  };
  exif?: {
    cameraMake: string | null;
    cameraModel: string | null;
    lensModel: string | null;
    focalLength: number | null;
    aperture: number | null;
    shutterSpeed: number | null;
    iso: number | null;
  };
  ai?: {
    description: string | null;
    indexedAt: string | null;
  };
  sync: {
    metadataRevision: number;
    exportedAt: string;
  };
}
```

Ez a típus a sidecar-export szerződése. Nem szabad összekeverni a jelenlegi `PhotoSidecar` megosztott típussal; annak átállítása külön kódmódosítási feladat.

## 6. Szerializálás és fájlkezelés

- Kódolás: UTF-8, BOM nélkül.
- JSON: szabványos JSON, kommentek nélkül.
- A szerializálás legyen determinisztikus: a mezők sorrendje a fenti szerződést kövesse; a `tags` és `collections` tömb stabil ID-sorrendben íródjon.
- A hiányzó opcionális objektum (`exif`, `ai`) elhagyható; a kötelező, de ismeretlen értékű mező `null`.
- A sidecar a JPG alapnevét használja, például `IMG_1234.json`.
- A kliens először ideiglenes fájlba írja a JSON-t, ellenőrzi a parse-olhatóságot és a kötelező mezőket, majd atomikusan cseréli a végleges fájlt.
- A JPG és a sidecar csak akkor tekinthető teljes helyi archívumelemnek, ha mindkettő a végleges helyén van, és a JPG hash-e egyezik a `photo.sha256` értékkel.
- Metaadat-frissítéskor csak a JSON cserélődik; az eredeti JPG-t nem kell újra letölteni.

## 7. Kompatibilitás és hibakezelés

- `schemaVersion !== 1`: a kliens ne írja át a sidecart; kompatibilitási hibát jelezzen.
- Hiányzó kötelező mező vagy hibás típus: a sidecar nem fogadható el, a helyi korábbi érvényes példányt meg kell őrizni.
- Hibás SHA-256 alak vagy nem 64 karakteres hash: érvénytelen sidecar.
- `metadataRevision` kisebb a helyi állapotadatbázisban rögzített revíziónál: a kliens ne írjon vissza régebbi metaadat-pillanatképet; jelezze az inkonzisztenciát.
- Azonos revízió és eltérő metaadat-tartalom: szerveroldali vagy exporthibaként kezelendő; ne írja felül csendben a helyi fájlt.
- `exportedAt` eltérése önmagában nem jelent metaadatváltozást.

## 8. D1/API leképezési összefoglaló

| Sidecar mező | Jelenlegi adatforrás |
|---|---|
| `photo.id` | `photos.id` |
| `photo.originalFilename` | `photos.original_filename` |
| `photo.mimeType` | `photos.mime_type` |
| `photo.fileSize` | `photos.file_size` |
| `photo.sha256` | `photos.sha256` |
| `photo.width`, `photo.height` | `photos.width`, `photos.height` |
| `photo.takenAt` | `photos.taken_at` |
| `photo.uploadedAt` | `photos.uploaded_at` |
| `metadata.title`, `description`, `rating` | `photos.title`, `photos.description`, `photos.rating` |
| `metadata.category` | `photos.category_id` + `categories.name` |
| `metadata.flagStatus`, `colorLabel` | `photos.flag_status`, `photos.color_label` |
| `metadata.tags` | `photo_tags` + `tags` |
| `metadata.collections` | `collection_photo_assignments` + `collections` + `collection_folders` |
| `exif` | normalizált EXIF oszlopok és GPS-koordináták a `photos` rekordból; a GPS strukturált mezői a térképes kereséshez indexelendők |
| `ai.description`, `ai.indexedAt` | `photos.ai_description`, `photos.ai_indexed_at` |
| `sync.metadataRevision` | bevezetendő `photos.metadata_revision` |
| `sync.exportedAt` | export API által generált időpont |

A tárolási állapot és a helyi fájlútvonal szándékosan nem része a sidecar-adatmodellnek. A térképes kereséshez szükséges koordináták kizárólag az eredeti EXIF GPS-adataiból származhatnak; a D1-ben külön, strukturált mezőként is tárolandók és térbeli lekérdezésre alkalmas indexelést igényelnek. A GPS nélküli fotók kulcsszavai nem helyettesítik a koordinátákat.

## 9. Implementációs határ

A specifikáció elfogadása után külön feladatként módosítható:

1. a `packages/shared/src/index.ts` új, verziózott sidecar típusra;
2. a Sync API a fenti JSON előállítására;
3. a D1-revízió és változásnapló, hogy minden sidecar-t érintő módosítás követhető legyen;
4. a Windows Sync kliens validátora és atomikus fájlírása.

E dokumentum létrehozása önmagában nem módosítja ezeket a komponenseket.
