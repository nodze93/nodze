import assert from 'node:assert/strict';
import test from 'node:test';
import { isoSedmica, najvecaSlika, naziv, rokIzSedmice } from './penny.js';

// Penny je 4.12.2026. svoj API zvao sa "2026-49" — provjereno u browseru.
test('isoSedmica: 4.12.2026. je sedmica 2026-49', () => {
  assert.equal(isoSedmica(new Date(Date.UTC(2026, 11, 4))), '2026-49');
});

test('isoSedmica: sedmica se piše sa dvije cifre', () => {
  assert.equal(isoSedmica(new Date(Date.UTC(2026, 0, 8))), '2026-02');
});

test('rokIzSedmice: 2026-49 je ponedjeljak 30.11. do subote 5.12.', () => {
  assert.deepEqual(rokIzSedmice('2026-49'), {
    validFrom: '2026-11-30',
    validTo: '2026-12-05',
  });
});

test('rokIzSedmice: nedjelja se NE uzima (Penny je zatvoren)', () => {
  const { validFrom, validTo } = rokIzSedmice('2026-49');
  const dana = (Date.parse(validTo!) - Date.parse(validFrom!)) / 86_400_000;
  assert.equal(dana, 5, 'pon→sub je pet dana razlike, ne šest');
});

test('rokIzSedmice: sedmica 1 zna preći u prethodnu godinu', () => {
  assert.deepEqual(rokIzSedmice('2026-01'), {
    validFrom: '2025-12-29',
    validTo: '2026-01-03',
  });
});

test('rokIzSedmice: smeće daje prazno, ne puca', () => {
  assert.deepEqual(rokIzSedmice(''), { validFrom: null, validTo: null });
  assert.deepEqual(rokIzSedmice('2026-99'), { validFrom: null, validTo: null });
  assert.deepEqual(rokIzSedmice('current'), { validFrom: null, validTo: null });
});

test('najvecaSlika: bira najveću ponuđenu', () => {
  assert.equal(
    najvecaSlika({ tileXs: 'https://a/xs.png', tileLg: 'https://a/lg.png' }),
    'https://a/lg.png',
  );
  assert.equal(najvecaSlika({ tileSm: 'https://a/sm.png' }), 'https://a/sm.png');
  assert.equal(najvecaSlika(null), null);
  assert.equal(najvecaSlika({ tileLg: 'ne-url' }), null);
});

test('naziv: skida fusnote i lijepi pakovanje', () => {
  assert.equal(
    naziv({ title: 'MILKA Weihnachtsmann*', quantity: 'je 90 g' }),
    'MILKA Weihnachtsmann — je 90 g',
  );
});

test('naziv: prazna pločica daje prazan naziv (pa se preskoči)', () => {
  assert.equal(naziv({}), '');
});
