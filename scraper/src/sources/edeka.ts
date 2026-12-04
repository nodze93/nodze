/**
 * =====================================================================
 *  IZVOR: EDEKA  (nacionalne sedmične akcije)
 * =====================================================================
 *  Nema browsera, nema API-ja: jedan HTTP zahtjev na /angebote/ i sve
 *  je u tom HTML-u. Stranica je server-rendered (provjereno u pravom
 *  browseru 4.12.2026. — 25 kartica, 25 slika, bez ijedne JS zamke).
 *
 *  Svaka ponuda je jedan `<article>` koji nosi svoje podatke u atributu
 *  `data-tracking-event` — HTML-escaped JSON za njihovu analitiku:
 *
 *      ["show_promotion", { promotion_item_name: "Salatgurke",
 *                           promotion_item_price: 0.69,
 *                           promotion_item_category: "Obst & Gemüse",
 *                           promotion_item_expiration_date: "2026-12-05T…",
 *                           promotion_variant: "NATIONAL", … }]
 *
 *  To je čistiji ulaz od klasa jer EDEKA koristi Tailwind (klase su
 *  `mb-auto font-display w-full`, bez ijednog semantičkog imena) — takve
 *  klase pucaju svakim redizajnom, a ime atributa ne.
 *
 *  ⚠️ CIJENU NE UZIMAMO IZ TOG JSON-a. `promotion_item_price` je NAJNIŽA
 *  cijena, a to je kod dijela artikala cijena SAMO UZ APLIKACIJU. Primjer
 *  od 4.12.2026.:
 *
 *      Müllermilch → JSON kaže 0.59, a u prodavnici bez aplikacije je 0.69
 *
 *  Zato se cijena čita iz teksta za čitače ekrana, koji ih razdvaja:
 *      „App Preis von 0.59€ | Rabattierter Preis von 0.69€ (-54% Rabatt)"
 *  Pravilo: Festpreis ili Rabattierter Preis — „App Preis" NIKAD.
 *  Isto pravilo kao `benefitPrice` kod Pennyja; ne prikazujemo cijenu
 *  koju čovjek bez njihove aplikacije ne može dobiti.
 *
 *  ⚠️ KARTICA BEZ CIJENE SE PRESKAČE. Od 229 kartica na jednom marketu:
 *      180  „Festpreis von N€"                       → uzima se
 *       24  „App Preis … | Festpreis von N€"          → uzima se Festpreis
 *        3  „Rabattierter Preis von N€ (-N% Rabatt)"  → uzima se, ima staru
 *        2  samo „App Preis von N€"                   → PRESKAČE se
 *       14  „Mit PAYBACK N Extra Punkte sammeln"      → PRESKAČE se
 *        4  „Aktion" bez cijene                       → PRESKAČE se
 *
 *  ⚠️ STARE CIJENE IMA MALO. Procenat stoji samo kod „Rabattierter
 *  Preis" (3 od 229), i stara se računa iz njega: stara = cijena / (1-p).
 *  Provjereno: Toffifee 0.99 i -34% → 1.50; Mövenpick 13.99 i -18% →
 *  17.06. `promotion_item_discount` iz JSON-a se NE koristi — kod
 *  artikala sa App cijenom je izračunat na nju, pa daje drugi broj.
 *  Ostali su „Angebot" bez procenta, kao REWE i Trinkgut.
 *
 *  ROK: JSON daje samo `promotion_item_expiration_date` (zadnji dan).
 *  EDEKA-ina sedmica ide ponedjeljak–subota, pa je validFrom = validTo
 *  minus pet dana. Bez roka se artikal NE upisuje — radije prazno nego
 *  izmišljen datum.
 *
 *  ⚠️ ZAŠTO SAMO /angebote/ A NE SVI MARKETI: EDEKA-ine ponude su
 *  STVARNO po marketu, ne po regiji. Izmjereno 4.12.2026.:
 *      market 022084 (91058 Erlangen)  → 229 ponuda
 *      market 071895 (58239 Schwerte)  → 186 ponuda
 *      zajedničkih naziva samo 20
 *      market 402087 (29574 Ebstorf)   →   6 ponuda
 *  Dakle jedan market NE predstavlja Njemačku. `/angebote/` je jedina
 *  stranica čije ponude važe svuda (`promotion_variant: "NATIONAL"`),
 *  pa se upisuje pod scope 'DE' kao Lidl i REWE — tačno i bez laganja.
 *
 *  Isti parser radi i na `/maerkte/<id>/angebote/`, pa kad se ikad uvedu
 *  gradovi u data/plz.txt, dodavanje marketa je jedan red u MARKETI.
 *  4.848 marketa sa ID-evima stoji u https://www.edeka.de/sitemap/maerkte.xml
 *
 *  robots.txt (provjereno 4.12.2026): „User-agent: * / Allow: /".
 *  Zabranjeno je samo nekoliko putanja koje nas ne tiču (nagradne igre,
 *  kontakt forme, dvije interne pretrage). /angebote/ je dozvoljeno.
 * =====================================================================
 */
import { config } from '../config.js';
import { cleanProductName, normalizeCategory, parsePrice } from '../normalize.js';
import { fetchRobots, isAllowed, type RobotsRules } from '../robots.js';
import type { ScrapedOffer, ScrapedStore, Source } from '../types.js';
import { NACIONALNI_PLZ, normPriceText } from './retailers.js';

const BASE = 'https://www.edeka.de';

/**
 * Stranice sa kojih čitamo. Danas samo nacionalna — vidi komentar gore.
 * Market se dodaje kao '/maerkte/022084/angebote/'.
 */
const MARKETI = ['/angebote/'];

/** Slike su na njihovom CDN-u; `imwidth` je njihov parametar. */
const SIRINA_SLIKE = 640;

interface Prate {
  promotion_item_name?: string | null;
  promotion_item_category?: string | null;
  promotion_item_expiration_date?: string | null;
  promotion_variant?: string | null;
  promotion_id?: string | null;
}

/** Jedan `<article>` po ponudi. */
export function blokovi(html: string): string[] {
  return html.split(/<article\b/).slice(1);
}

/**
 * `data-tracking-event="[&quot;show_promotion&quot;,{…}]"` → objekat.
 * Vraća null kad atributa nema ili JSON ne prođe — kartica se preskoči.
 */
export function pratiEvent(blok: string): Prate | null {
  const m = /data-tracking-event="([^"]*)"/i.exec(blok);
  if (!m?.[1]) return null;
  const json = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  try {
    const p: unknown = JSON.parse(json);
    const o = Array.isArray(p) ? p[1] : p;
    return o && typeof o === 'object' ? (o as Prate) : null;
  } catch {
    return null;
  }
}

/** Sav tekst iz `<span class="sr-only">` u jednom bloku, spojen. */
export function tekstZaCitace(blok: string): string {
  const re = /<span[^>]+class="[^"]*\bsr-only\b[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
  const dijelovi: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(blok)) !== null) {
    dijelovi.push((m[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  }
  return dijelovi.join(' | ');
}

/**
 * Cijena i stara cijena iz teksta za čitače ekrana.
 *   „Festpreis von 0.69€"                                → 0.69, bez stare
 *   „App Preis von 0.59€ | Festpreis von 0.69€"          → 0.69, bez stare
 *   „Rabattierter Preis von 0.99€ (Insgesamt -34% …)"    → 0.99, stara 1.50
 *   „App Preis von 0.59€"  (samo to)                     → null (preskoči)
 *   „Mit PAYBACK …", „Aktion"                            → null (preskoči)
 */
export function cijene(sr: string): { newPrice: number; oldPrice: number | null } | null {
  const fest = /Festpreis\s+von\s+([\d.,]+)\s*€/i.exec(sr);
  const rab = /Rabattierter\s+Preis\s+von\s+([\d.,]+)\s*€/i.exec(sr);
  // ⚠️ EDEKA piše cijenu sa TAČKOM („0.69"), kao Kaufland i Trinkgut.
  // Bez `normPriceText` bi `parsePrice` iz „0.69" izvukao samo „0" i
  // ponuda bi tiho ispala jer cijena nije veća od nule.
  const nova = parsePrice(normPriceText(fest?.[1] ?? rab?.[1] ?? '', true));
  if (nova === null || nova <= 0) return null;

  // Procenat stoji samo kod „Rabattierter Preis"; Festpreis nema staru.
  if (fest) return { newPrice: nova, oldPrice: null };

  const pct = /-\s*(\d{1,2}(?:[.,]\d)?)\s*%/.exec(sr);
  const p = pct?.[1] ? Number.parseFloat(pct[1].replace(',', '.')) : NaN;
  if (!Number.isFinite(p) || p <= 0 || p >= 100) return { newPrice: nova, oldPrice: null };

  const stara = Math.round((nova / (1 - p / 100)) * 100) / 100;
  return { newPrice: nova, oldPrice: stara > nova ? stara : null };
}

/** Slika sa njihovog CDN-a, sa `imwidth` podignutim na čitljivu širinu. */
export function slika(blok: string): string | null {
  const m = /<img[^>]+src="(https:\/\/offer-images\.api\.edeka\/[^"]+)"/i.exec(blok);
  if (!m?.[1]) return null;
  return m[1].replace(/([?&])imwidth=\d+/i, `$1imwidth=${SIRINA_SLIKE}`);
}

/** Opis pod nazivom: „versch. Sorten, z.B. Erdbeer-Geschmack, 400ml". */
export function opis(blok: string): string {
  const m = /<p[^>]+class="[^"]*\bline-clamp-2\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(blok);
  return (m?.[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * „2026-12-05T00:00:00Z" → { validFrom: '2026-11-30', validTo: '2026-12-05' }.
 * EDEKA-ina sedmica je ponedjeljak–subota, pa je početak pet dana ranije.
 */
export function rok(istek: string | null | undefined): {
  validFrom: string | null;
  validTo: string | null;
} {
  if (!istek) return { validFrom: null, validTo: null };
  const d = new Date(istek);
  if (Number.isNaN(d.getTime())) return { validFrom: null, validTo: null };
  const pocetak = new Date(d);
  pocetak.setUTCDate(d.getUTCDate() - 5);
  return {
    validFrom: pocetak.toISOString().slice(0, 10),
    validTo: d.toISOString().slice(0, 10),
  };
}

/** Naziv + pakovanje, kao kod Pennyja: „Storck Toffifee — versch. Sorten, 125g". */
export function naziv(ime: string | null | undefined, dodatak: string): string {
  const osnovni = (ime ?? '').replace(/[*¹²³]+/g, '').trim();
  if (!osnovni) return '';
  const kratki = dodatak.length > 0 && dodatak.length <= 60 ? dodatak : '';
  const spoj = kratki ? `${osnovni} — ${kratki}` : osnovni;
  return (cleanProductName(spoj) ?? '').slice(0, 140);
}

async function html(putanja: string): Promise<string | null> {
  try {
    const res = await fetch(BASE + putanja, {
      headers: {
        'User-Agent': config.userAgent,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'de-DE,de;q=0.9',
      },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export class EdekaSource implements Source {
  readonly name = 'edeka';
  private kes: ScrapedOffer[] | null = null;
  private robots: RobotsRules | null | undefined;

  async listStores(plz: string): Promise<ScrapedStore[]> {
    // Nacionalne ponude → samo nacionalna „kanta", kao Lidl, REWE i Penny.
    if (plz !== NACIONALNI_PLZ) return [];
    return [
      { name: 'EDEKA', slug: 'edeka', url: `${BASE}/angebote/`, logoUrl: null, scope: 'DE' },
    ];
  }

  async listOffers(): Promise<ScrapedOffer[]> {
    if (this.kes) return this.kes;

    if (config.respectRobots) {
      if (this.robots === undefined) this.robots = await fetchRobots(BASE, config.userAgent);
      if (!isAllowed(this.robots ?? null, MARKETI[0] ?? '/angebote/')) {
        console.log('    [edeka] robots.txt ne dozvoljava /angebote/ — preskačem');
        this.kes = [];
        return [];
      }
    }

    const poKljucu = new Map<string, ScrapedOffer>();
    let palihStranica = 0;
    let bezCijene = 0;
    let bezRoka = 0;

    for (const putanja of MARKETI) {
      const stranica = await html(putanja);
      if (stranica === null) {
        palihStranica += 1;
        continue;
      }

      for (const blok of blokovi(stranica)) {
        const p = pratiEvent(blok);
        if (!p) continue;

        const c = cijene(tekstZaCitace(blok));
        if (!c) {
          bezCijene += 1;
          continue;
        }

        const ime = naziv(p.promotion_item_name, opis(blok));
        if (!ime) continue;

        const { validFrom, validTo } = rok(p.promotion_item_expiration_date);
        if (!validTo) {
          bezRoka += 1;
          continue;
        }

        // Isti artikal stoji dva puta u HTML-u (kartica + dijalog).
        const kljuc = `${p.promotion_id ?? ime.toLowerCase()}|${c.newPrice}`;
        if (poKljucu.has(kljuc)) continue;

        poKljucu.set(kljuc, {
          productName: ime,
          newPrice: c.newPrice,
          oldPrice: c.oldPrice,
          // „Sonstiges" od njih ne govori ništa — tada ime nosi kategoriju.
          category: normalizeCategory(
            /sonstiges/i.test(p.promotion_item_category ?? '') ? null : p.promotion_item_category,
            ime,
          ),
          imageUrl: slika(blok),
          validFrom,
          validTo,
          sourceUrl: BASE + putanja,
          externalId: p.promotion_id ? `edeka-${p.promotion_id}` : null,
          ean: null,
        });
      }
    }

    // Jedina stranica koju čitamo; ako ona padne, nema šta da se upiše.
    if (palihStranica === MARKETI.length) {
      throw new Error(`EDEKA: nijedna od ${MARKETI.length} stranica nije odgovorila — probaj ponovo`);
    }

    const ponude = [...poKljucu.values()];
    const saSlikom = ponude.filter((o) => o.imageUrl).length;
    const saStarom = ponude.filter((o) => o.oldPrice !== null).length;
    console.log(
      `    [slike] EDEKA: ${ponude.length} artikala, ${saSlikom} sa slikom` +
        (bezCijene ? ` | ${bezCijene} kartica bez cijene preskočeno (PAYBACK/App/Aktion)` : ''),
    );
    console.log(
      `    [datumi] EDEKA: ${ponude.length}/${ponude.length} sa datumom` +
        (bezRoka ? ` | ${bezRoka} bez roka preskočeno` : '') +
        ` | ${saStarom} sa starom cijenom (ostali su „Angebot")`,
    );

    this.kes = ponude;
    return ponude;
  }
}
