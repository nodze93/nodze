import assert from 'node:assert/strict';
import test from 'node:test';
import { blokovi, cijene, naziv, opis, pratiEvent, rok, slika, tekstZaCitace } from './edeka.js';

// Sve ispod je prepisano iz pravog HTML-a sa www.edeka.de/angebote/, 4.12.2026.
const KARTICA = `<article class="theme-grey-dark group/card" data-tracking-event="[&quot;show_promotion&quot;,{&quot;promotion_item_name&quot;:&quot;Storck Toffifee&quot;,&quot;promotion_item_category&quot;:&quot;Knabbern &amp; Naschen&quot;,&quot;promotion_item_price&quot;:0.99,&quot;promotion_item_expiration_date&quot;:&quot;2026-12-05T00:00:00Z&quot;,&quot;promotion_variant&quot;:&quot;NATIONAL&quot;,&quot;promotion_id&quot;:&quot;16197900&quot;}]" data-tracking-trigger="reveal">
  <h2 class="font-display"><a href="#angebot-x" class="after:cover line-clamp-1"><span class="sr-only">Angebot:</span>Storck Toffifee</a></h2>
  <div aria-hidden="true" class="font-display"><span class="block px-2">0.99</span></div>
  <span class="sr-only">Rabattierter Preis von 0.99€ (Insgesamt -34% Rabatt)</span>
  <p class="line-clamp-2">versch. Sorten, 125g</p>
  <img src="https://offer-images.api.edeka/7b722eb3_toffifee.png?imwidth=360" alt="">
</article>`;

test('blokovi: dijeli HTML po karticama', () => {
  assert.equal(blokovi(`<main>${KARTICA}${KARTICA}</main>`).length, 2);
  assert.equal(blokovi('<main>nema nista</main>').length, 0);
});

test('pratiEvent: čita escapovani JSON iz data-tracking-event', () => {
  const p = pratiEvent(KARTICA);
  assert.equal(p?.promotion_item_name, 'Storck Toffifee');
  assert.equal(p?.promotion_item_category, 'Knabbern & Naschen'); // &amp; dekodiran
  assert.equal(p?.promotion_id, '16197900');
});

test('pratiEvent: bez atributa ili sa pokvarenim JSON-om vraća null', () => {
  assert.equal(pratiEvent('<article>bez atributa</article>'), null);
  assert.equal(pratiEvent('<article data-tracking-event="{ne-json"></article>'), null);
});

test('cijene: Festpreis je obična cijena bez stare', () => {
  assert.deepEqual(cijene('Angebot: | Festpreis von 0.69€'), { newPrice: 0.69, oldPrice: null });
});

test('cijene: App Preis se NIKAD ne uzima kad postoji prava cijena', () => {
  // U prodavnici bez aplikacije se plaća 0.69, ne 0.59.
  assert.deepEqual(cijene('App Preis von 0.59€ | Festpreis von 0.69€'), {
    newPrice: 0.69,
    oldPrice: null,
  });
});

test('cijene: samo App Preis → ponuda se preskače', () => {
  assert.equal(cijene('Angebot: | App Preis von 0.59€'), null);
});

test('cijene: Rabattierter Preis daje staru cijenu iz procenta', () => {
  // 0.99 uz -34% znači da je prije bilo 1.50.
  assert.deepEqual(cijene('Rabattierter Preis von 0.99€ (Insgesamt -34% Rabatt)'), {
    newPrice: 0.99,
    oldPrice: 1.5,
  });
  // 13.99 uz -18% → 17.06
  assert.deepEqual(cijene('App Preis von 12.99€ | Rabattierter Preis von 13.99€ (Insgesamt -18% Rabatt)'), {
    newPrice: 13.99,
    oldPrice: 17.06,
  });
});

test('cijene: kartice bez cijene (PAYBACK, Aktion) daju null', () => {
  assert.equal(cijene('Mit PAYBACK 10 Extra Punkte sammeln'), null);
  assert.equal(cijene('Aktion'), null);
  assert.equal(cijene(''), null);
});

test('tekstZaCitace: skuplja sve sr-only spanove', () => {
  const sr = tekstZaCitace(KARTICA);
  assert.match(sr, /Angebot:/);
  assert.match(sr, /Rabattierter Preis von 0\.99€/);
});

test('slika: hotlink sa njihovog CDN-a, širina podignuta', () => {
  assert.equal(
    slika(KARTICA),
    'https://offer-images.api.edeka/7b722eb3_toffifee.png?imwidth=640',
  );
  assert.equal(slika('<article>bez slike</article>'), null);
});

test('opis: čita pakovanje ispod naziva', () => {
  assert.equal(opis(KARTICA), 'versch. Sorten, 125g');
  assert.equal(opis('<article></article>'), '');
});

test('rok: istek je subota, početak je ponedjeljak te sedmice', () => {
  assert.deepEqual(rok('2026-12-05T00:00:00Z'), {
    validFrom: '2026-11-30',
    validTo: '2026-12-05',
  });
});

test('rok: bez datuma ili sa smećem ostaje prazno (artikal se ne upisuje)', () => {
  assert.deepEqual(rok(null), { validFrom: null, validTo: null });
  assert.deepEqual(rok('nije datum'), { validFrom: null, validTo: null });
});

test('naziv: lijepi pakovanje i skida fusnote', () => {
  assert.equal(naziv('Storck Toffifee*', 'versch. Sorten, 125g'), 'Storck Toffifee — versch. Sorten, 125g');
});

test('naziv: predug opis se ne lijepi, prazno ime daje prazno', () => {
  const dug = 'a'.repeat(80);
  assert.equal(naziv('Salatgurke', dug), 'Salatgurke');
  assert.equal(naziv(null, 'bilo sta'), '');
});
