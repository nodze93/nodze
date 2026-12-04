/**
 * =====================================================================
 *  IZVOR: PENNY  (nacionalne sedmične akcije, REWE grupa)
 * =====================================================================
 *  Najčistiji izvor koji imamo. Penny ima JAVNI JSON API koji njihova
 *  vlastita stranica koristi da popuni pločice:
 *
 *      GET https://www.penny.de/.rest/offers/by-category/{GGGG-SS}/{kategorija}
 *
 *  `{GGGG-SS}` je ISO sedmica ("2026-49"), `{kategorija}` je slug iz
 *  menija na /angebote. Odgovor je:
 *
 *      { "offerTiles": [ { title, price, listPrice, quantity, type,
 *                          advantage, basePrice, benefitPrice,
 *                          imageRendition: { tileXs, tileSm, tileMd, tileLg } } ] }
 *
 *  ⚠️ ZAŠTO NE ČITAMO HTML: /angebote jeste server-rendered, ali pločice
 *  su u njemu samo prazne ljuske (`li.tile-list__item--placeholder`) sa
 *  skrivenim tekstom za čitače ekrana. Cijena, slika i stara cijena
 *  dolaze tek iz ovog API-ja. Provjereno u pravom browseru 4.12.2026.
 *
 *  ⚠️ `benefitPrice` JE CIJENA SAMO UZ APLIKACIJU („Nur mit App"), i NE
 *  smije se prikazati kao obična cijena. Uzima se isključivo `price`.
 *
 *  ⚠️ STARE CIJENE IMA MALO. Od 516 ponuda u dvije sedmice samo njih 26
 *  nosi `listPrice`. Ostali su „Angebot" bez procenta, kao REWE — to nije
 *  greška scrapera nego to što izvor daje.
 *
 *  ⚠️ PRAZNE PLOČICE: među ponudama ima banera bez naziva i cijene
 *  (26 od 516). Preskaču se.
 *
 *  ČITAMO DVIJE SEDMICE: tekuću i sljedeću. Sljedeća ima validFrom u
 *  budućnosti pa je filter po datumu krije dok ne počne, i sama se upali
 *  u ponedjeljak — isto kao kod REWE-a.
 *
 *  Rok: Penny radi ponedjeljak–subota, pa je validFrom ponedjeljak te
 *  ISO sedmice, a validTo subota. Nedjelju NE uzimamo — prodavnica je
 *  zatvorena, a ponuda bi visjela dan duže nego što vrijedi.
 *
 *  robots.txt (provjereno 4.12.2026): "User-agent: * / Allow: /" —
 *  dozvoljeno je sve, bez ijednog Disallow pravila.
 * =====================================================================
 */
import { config } from '../config.js';
import { cleanProductName, normalizeCategory, parsePrice } from '../normalize.js';
import { fetchRobots, isAllowed, type RobotsRules } from '../robots.js';
import type { ScrapedOffer, ScrapedStore, Source } from '../types.js';
import { NACIONALNI_PLZ } from './retailers.js';

const BASE = 'https://www.penny.de';
const API = (sedmica: string, kategorija: string) =>
  `/.rest/offers/by-category/${sedmica}/${kategorija}`;

/**
 * Kategorije iz menija na /angebote (4.12.2026). Ako Penny doda novu,
 * ona se jednostavno neće čitati — ne puca ništa. Ako ukine neku, API
 * vrati prazno i to se samo prebroji u „bez rezultata".
 */
const KATEGORIJE: Record<string, string> = {
  'top-angebote': 'Top-Angebote',
  'obst-und-gemuese': 'Obst',
  'fleisch-und-wurst': 'Fleisch',
  kuehlregal: 'Molkerei',
  'suessigkeiten-und-snacks': 'Suesses',
  getraenke: 'Getraenke',
  'kochen-und-backen': 'Kochen',
  'drogerie-und-haushalt': 'Drogerie',
  'haushalt-und-wohnen': 'Haushalt',
  'food-highlights-fuer-alle': 'Lebensmittel',
  'sparen-auf-top-marken': 'Lebensmittel',
  'dauerhaft-im-preis-gesenkt': 'Lebensmittel',
  'weitere-angebote': 'Sonstiges',
  partyspass: 'Sonstiges',
  'sport-und-freizeit': 'Freizeit',
  kinderwelt: 'Freizeit',
  'garten-und-baumarkt': 'Garten',
  pflanzen: 'Garten',
};

interface PennyTile {
  title?: string;
  price?: string;
  listPrice?: string | null;
  quantity?: string | null;
  type?: string | null;
  basePrice?: string | null;
  imageRendition?: Record<string, string> | null;
}

/** ISO sedmica za dati datum → "2026-49". */
export function isoSedmica(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dan = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dan); // četvrtak te sedmice određuje godinu
  const prvi = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const broj = Math.ceil(((t.getTime() - prvi.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-${String(broj).padStart(2, '0')}`;
}

/**
 * "2026-49" → ponedjeljak i subota te sedmice.
 * ISO pravilo: 4. januar je uvijek u sedmici 1.
 */
export function rokIzSedmice(sedmica: string): {
  validFrom: string | null;
  validTo: string | null;
} {
  const m = /^(\d{4})-(\d{1,2})$/.exec(sedmica);
  if (!m?.[1] || !m[2]) return { validFrom: null, validTo: null };
  const godina = Number(m[1]);
  const broj = Number(m[2]);
  if (broj < 1 || broj > 53) return { validFrom: null, validTo: null };

  const cetvrti = new Date(Date.UTC(godina, 0, 4));
  const dan = cetvrti.getUTCDay() || 7;
  const ponedjeljak = new Date(cetvrti);
  ponedjeljak.setUTCDate(cetvrti.getUTCDate() - (dan - 1) + (broj - 1) * 7);
  const subota = new Date(ponedjeljak);
  subota.setUTCDate(ponedjeljak.getUTCDate() + 5); // pon + 5 = subota

  return {
    validFrom: ponedjeljak.toISOString().slice(0, 10),
    validTo: subota.toISOString().slice(0, 10),
  };
}

/** Najveća ponuđena slika iz `imageRendition`. */
export function najvecaSlika(r: Record<string, string> | null | undefined): string | null {
  if (!r) return null;
  for (const k of ['tileLg', 'tileMd', 'tileSm', 'tileXs']) {
    const u = r[k];
    if (typeof u === 'string' && /^https?:\/\//.test(u)) return u;
  }
  return null;
}

/**
 * Naziv + pakovanje: "MILKA Weihnachtsmann*" + "je 90 g".
 * Zvjezdica je fusnota sa letka i korisniku ne znači ništa.
 */
export function naziv(tile: PennyTile): string {
  const osnovni = (tile.title ?? '').replace(/[*¹²³]+/g, '').trim();
  const kol = (tile.quantity ?? '').trim();
  const spoj = kol ? `${osnovni} — ${kol}` : osnovni;
  // cleanProductName vraća null za smeće (prazno, samo znakovi…).
  return (cleanProductName(spoj) ?? '').slice(0, 140);
}

/**
 * `undefined` = kategorija te sedmice ne postoji (HTTP 404 i slično) —
 *               to je normalno, Penny svake sedmice nema sve rubrike.
 * `null`      = mreža/timeout, dakle PRAVI kvar koji se broji u alarm.
 * Bez te razlike bi tri uredno nepostojeće rubrike izgledale kao tri
 * pada i nepotrebno trošile prag za ponovni pokušaj.
 */
async function json<T>(putanja: string): Promise<T | null | undefined> {
  try {
    const res = await fetch(BASE + putanja, {
      headers: {
        'User-Agent': config.userAgent,
        Accept: 'application/json',
        'Accept-Language': 'de-DE,de;q=0.9',
      },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!res.ok) return undefined;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export class PennySource implements Source {
  readonly name = 'penny';
  private kes: ScrapedOffer[] | null = null;
  private robots: RobotsRules | null | undefined;

  async listStores(plz: string): Promise<ScrapedStore[]> {
    // Akcije su nacionalne → samo nacionalna „kanta", kao Lidl i REWE.
    if (plz !== NACIONALNI_PLZ) return [];
    return [
      { name: 'PENNY', slug: 'penny', url: `${BASE}/angebote`, logoUrl: null, scope: 'DE' },
    ];
  }

  async listOffers(): Promise<ScrapedOffer[]> {
    if (this.kes) return this.kes;

    if (config.respectRobots) {
      if (this.robots === undefined) this.robots = await fetchRobots(BASE, config.userAgent);
      if (!isAllowed(this.robots ?? null, '/.rest/offers/')) {
        console.log('    [penny] robots.txt ne dozvoljava API — preskačem');
        this.kes = [];
        return [];
      }
    }

    const sada = new Date();
    const sljedeca = new Date(sada);
    sljedeca.setUTCDate(sada.getUTCDate() + 7);
    const sedmice = [isoSedmica(sada), isoSedmica(sljedeca)];

    const poKljucu = new Map<string, ScrapedOffer>();
    let praznihKategorija = 0;
    let palihKategorija = 0;
    let bezNazivaIliCijene = 0;

    for (const sedmica of sedmice) {
      const { validFrom, validTo } = rokIzSedmice(sedmica);
      if (!validTo) continue; // bez roka ponuda ne bi ni trebala da se prikaže

      for (const [slug, kategorija] of Object.entries(KATEGORIJE)) {
        const odgovor = await json<{ offerTiles?: PennyTile[] }>(API(sedmica, slug));
        if (odgovor === undefined) continue; // rubrike nema te sedmice — uredu
        if (odgovor === null) {
          palihKategorija += 1;
          continue;
        }

        const plocice = odgovor.offerTiles ?? [];
        if (plocice.length === 0) praznihKategorija += 1;

        for (const t of plocice) {
          // Baneri bez naziva ili cijene — nisu ponude.
          const ime = naziv(t);
          const cijena = parsePrice(t.price ?? '');
          if (!ime || cijena === null || cijena <= 0) {
            bezNazivaIliCijene += 1;
            continue;
          }

          // Stara cijena samo ako je STVARNO veća — inače bi popust bio lažan.
          const stara = parsePrice(t.listPrice ?? '');
          const oldPrice = stara !== null && stara > cijena ? stara : null;

          // Isti artikal zna biti u više kategorija iste sedmice.
          const kljuc = `${sedmica}|${ime.toLowerCase()}|${cijena}`;
          if (poKljucu.has(kljuc)) continue;

          poKljucu.set(kljuc, {
            productName: ime,
            newPrice: cijena,
            oldPrice,
            category: normalizeCategory(kategorija, ime),
            imageUrl: najvecaSlika(t.imageRendition),
            validFrom,
            validTo,
            sourceUrl: `${BASE}/angebote`,
            externalId: `penny-${sedmica}-${kljuc.slice(0, 60)}`,
            ean: null,
          });
        }
      }
    }

    // Isti prag kao kod REWE-a: par kategorija smije zakazati, ali kad padne
    // četvrtina, snapshot bi bio okrnjen a status svejedno „ok".
    if (palihKategorija >= 5) {
      throw new Error(
        `PENNY: ${palihKategorija}/${Object.keys(KATEGORIJE).length * sedmice.length} poziva palo — probaj ponovo`,
      );
    }

    const ponude = [...poKljucu.values()];
    const saSlikom = ponude.filter((p) => p.imageUrl).length;
    const saStarom = ponude.filter((p) => p.oldPrice !== null).length;
    console.log(
      `    [slike] PENNY: ${ponude.length} artikala, ${saSlikom} sa slikom` +
        (praznihKategorija ? ` | ${praznihKategorija} kategorija bez rezultata` : '') +
        (bezNazivaIliCijene ? ` | ${bezNazivaIliCijene} praznih pločica preskočeno` : ''),
    );
    console.log(
      `    [datumi] PENNY: ${ponude.length}/${ponude.length} sa datumom | sedmice: ${sedmice.join(', ')}` +
        ` | ${saStarom} sa starom cijenom (ostali su „Angebot")`,
    );

    this.kes = ponude;
    return ponude;
  }
}
