import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import Papa from 'papaparse';

// Execute the real parser only, without importing the legacy module's writers.
const sourcePath = fs.existsSync('server/utils/catalogSource.ts') ? 'server/utils/catalogSource.ts' : 'server/utils/sheets.ts';
const source = fs.readFileSync(sourcePath, 'utf8');
const ast = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
const names = new Set(['parsePrice', 'formatRupiah', 'slugify', 'normalizeProductName', 'SHEET_CATEGORIES', 'DEFAULT_CATEGORY_EXTRA', 'MOKA_IMAGES', 'HOIST_LINKS', 'GAGA_LINKS', 'MEANREAL_LINKS', 'RENTAL_MASTER_REVISION_MAP', 'parseSheetRows']);
const statements = ast.statements.filter(st => names.has(st.name?.text || (ts.isVariableStatement(st) ? st.declarationList.declarations[0].name.text : ''))).map(st => st.getText(ast));
const context = { Papa, console, store: { categoryExtra: {} } };
vm.createContext(context);
vm.runInContext(ts.transpileModule(statements.join('\n').replace(/export /g, '') + '\nglobalThis.parse = parseSheetRows', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);

test('Cabinet uses named price and SKU columns, never numbers in description', () => {
  const csv = Papa.unparse([
    ['MODEL','TIPE','UKURAN','DESKRIPSI','HARGA','SKU'],
    ['Cabinet Iron','Outdoor','96x96cm','Fans: 2 pcs; PSU: 3 pcs; RC: 1 pc','Rp1,136,000','CAB-IR-OUT-96X96'],
  ]);
  const [item] = context.parse('cabinet', csv);
  assert.equal(item.price, 1136000);
  assert.equal(item.sku, 'CAB-IR-OUT-96X96');
  assert.match(item.model, /96x96cm/);
});

test('Instalasi LED extracts modular and cabinet prices correctly', () => {
  const csv = Papa.unparse([
    ['MODEL (R-X)','TIPE','HARGA MODULAR','HARGA CABINET'],
    ['Qiangli Indoor','Qiangli P2.5 Pro 1/32s','Rp11,200,000','Rp14,700,000'],
  ]);
  const [item] = context.parse('mvg_instalasi_led', csv);
  assert.equal(item.price, 14700000);
  assert.equal(item.metadata.hargaModular, 11200000);
  assert.equal(item.metadata.hargaModularFormatted, 'Rp 11.200.000');
  assert.equal(item.metadata.hargaCabinet, 14700000);
  assert.equal(item.metadata.hargaCabinetFormatted, 'Rp 14.700.000');
  assert.match(item.metadata.specification, /Modular: Rp 11\.200\.000 • Cabinet: Rp 14\.700\.000/);
});

test('Instalasi LED master emits two literal ERP variants for one package row', () => {
  const row = new Array(64).fill('');
  row[0] = '1';
  row[1] = 'QiangLi Module';
  row[2] = 'Indoor';
  row[3] = 'Qiangli P4 Pro';
  row[4] = '16x32cm';
  row[55] = 'Rp8,200,000';
  row[56] = 'Rp6,900,000';
  row[57] = 'PKT-260929-PAKEQIA-23';
  row[58] = 'Rp11,300,000';
  row[59] = 'Rp9,000,000';
  row[60] = 'FNC-260929-PAKEQIA-17';

  const parsed = context.parse('mvg_instalasi_led', Papa.unparse([['No', 'TYPE'], row]));
  assert.equal(parsed.length, 2);
  assert.equal(JSON.stringify(parsed.map(item => ({
    id: item.id,
    sku: item.sku,
    erp: item.metadata.skuErp,
    variant: item.metadata.variant,
    price: item.price,
    modular: item.metadata.hargaModular,
    cabinet: item.metadata.hargaCabinet,
  }))), JSON.stringify([
    { id: 'mvg_instalasi_led-1-modular', sku: 'PKT-260929-PAKEQIA-23', erp: 'PKT-260929-PAKEQIA-23', variant: 'MODULAR', price: 8200000, modular: 8200000, cabinet: null },
    { id: 'mvg_instalasi_led-1-cabinet', sku: 'FNC-260929-PAKEQIA-17', erp: 'FNC-260929-PAKEQIA-17', variant: 'CABINET', price: 11300000, modular: null, cabinet: 11300000 },
  ]));
  assert.match(parsed[0].model, /Modular$/);
  assert.match(parsed[1].model, /Cabinet$/);
  assert.match(parsed[0].description, /Paket Instalasi LED Videotron/);
  assert.equal(parsed[0].image, '/images/products/instalasi-led/modular-installation.png');
  assert.equal(parsed[1].image, '/images/products/instalasi-led/cabinet-indoor-installation.png');
  assert.equal(JSON.stringify(parsed[0].images), JSON.stringify(['/images/products/instalasi-led/modular-installation.png']));
  assert.equal(JSON.stringify(parsed[1].images), JSON.stringify(['/images/products/instalasi-led/cabinet-indoor-installation.png']));
});

test('Instalasi LED reads current Sheet exports with blank BF/BJ image cells', () => {
  const row = new Array(66).fill('');
  row[0] = '20';
  row[2] = 'Outdoor';
  row[3] = 'Qiangli P8 Pro';
  row[55] = 'Rp8,200,000';
  row[57] = ''; // BF: embedded Modular image cell retained by CSV export
  row[58] = 'PKT-OUTDOOR-01'; // BG: literal ERP SKU
  row[59] = 'Rp11,300,000';
  row[61] = ''; // BJ: embedded Cabinet image cell retained by CSV export
  row[62] = 'FNC-OUTDOOR-01'; // BK: literal ERP SKU

  const parsed = context.parse('mvg_instalasi_led', Papa.unparse([['No', 'TYPE'], row]));
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].sku, 'PKT-OUTDOOR-01');
  assert.equal(parsed[1].sku, 'FNC-OUTDOOR-01');
  assert.equal(parsed[0].price, 8200000);
  assert.equal(parsed[1].price, 11300000);
  assert.equal(parsed[0].image, '/images/products/instalasi-led/modular-installation.png');
  assert.equal(parsed[1].image, '/images/products/instalasi-led/cabinet-outdoor-installation.png');
});

test('Qiangli master preserves catalog SKU and explicit ERP variant identity', () => {
  const rows = ['25', '26', '30'].map(no => {
    const row = new Array(64).fill('');
    row[0] = no; row[1] = 'Qiangli Module'; row[2] = no === '30' ? 'Indoor' : 'Outdoor';
    row[3] = no === '25' ? 'Qiangli P2.5 Pro' : no === '26' ? 'Qiangli P2 Pro' : 'Qiangli P1.2 Pro COB';
    row[4] = '16x32cm'; row[13] = 'Rp456,679'; row[15] = 'Rp549,000'; row[18] = '7680';
    row[16] = no === '25' ? 'QL-MOD-OUTDOOR-P2-PRO' : no === '26' ? 'MOD-260927-QLP2PRO-02' : '';
    row[63] = no === '25' ? 'QL-MOD-OUTDOOR-P25-PRO' : no === '26' ? 'QL-MOD-OUTDOOR-P2-PRO' : '';
    return row;
  });
  const parsed = context.parse('qiangli', Papa.unparse([['No', 'TYPE'], ...rows]));
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].id, 'qiangli-25');
  assert.equal(parsed[0].metadata.skuErp, 'QL-MOD-OUTDOOR-P2-PRO');
  assert.equal(parsed[1].sku, 'QL-MOD-OUTDOOR-P2-PRO');
  assert.equal(parsed[1].metadata.skuErp, 'MOD-260927-QLP2PRO-02');
  assert.equal(parsed[0].metadata.hpp, 456679);
  assert.equal(parsed[0].price, 549000);
  assert.equal(parsed[0].model, 'Qiangli P2.5 Pro Outdoor');
  assert.equal(parsed[2].id, 'qiangli-30');
  assert.equal(parsed[2].metadata.skuErp, undefined);
});

test('Lampro module parses multi-column sheet format with SKU ERP and HPP', () => {
  const row = new Array(42).fill('');
  row[0] = '1';
  row[1] = 'Lampro Module';
  row[2] = 'Indoor';
  row[3] = 'Lampro P4 Pro';
  row[4] = '16x32cm';
  row[14] = 'Rp217,011';
  row[16] = 'Rp246,000';
  row[17] = 'MOD-260927-LPP4PRO-01';
  row[19] = '7680';
  row[41] = 'LAM-IN-P4-PRO';

  const csv = Papa.unparse([
    ['No', 'MODEL', 'TIPE', 'TYPE', 'SIZE'],
    row
  ]);
  const [item] = context.parse('lampro', csv);
  assert.equal(item.price, 246000);
  assert.equal(item.sku, 'LAM-IN-P4-PRO');
  assert.equal(item.metadata.skuErp, 'MOD-260927-LPP4PRO-01');
  assert.equal(item.metadata.hpp, 217011);
  assert.equal(item.model, 'Lampro P4 Pro Indoor');
});

test('Novastar parses multi-column format and resolves ERP aliases and fallback SKUs', () => {
  const row1 = new Array(18).fill('');
  row1[0] = 'Novastar';
  row1[1] = 'NovaStar H Series 1×HDMI2.0 Output Card';
  row1[2] = 'H Series I/O Card';
  row1[4] = 'NS-OC-1HDMI-2.0-H';
  row1[5] = 'NS-OC-1HDMI-2.0-H';
  row1[13] = 'Rp13,000,000';
  row1[14] = '25%';
  row1[15] = 'Rp16,251,000';

  const row2 = new Array(18).fill('');
  row2[0] = 'Novastar';
  row2[1] = 'Novastar NV7508 Receiving Card';
  row2[2] = 'Receiving Card';
  row2[4] = 'NS-RC-DH7508-8P';
  row2[5] = 'NS-RC-NV7508-8P';
  row2[13] = 'Rp164,398';
  row2[14] = '17%';
  row2[15] = 'Rp193,000';

  const row3 = new Array(18).fill('');
  row3[0] = 'Novastar';
  row3[1] = 'NovaPro UHD Jr Video Controller';
  row3[2] = 'Video Processor';
  row3[4] = 'BELUM ADA DI ERP';
  row3[5] = 'NS-VP-NOVAPRO-UHD-JR';
  row3[13] = 'Rp67,184,440';
  row3[14] = '25%';
  row3[15] = 'Rp83,981,000';

  const parsed = context.parse('novastar', Papa.unparse([['MODEL', 'MODEL', 'DESCRIPTION', '', 'SKU ERP', 'SKU', '', '', '', '', '', '', '', 'Capital/HPP', 'PROFIT', 'SELLING PRICE'], row1, row2, row3]));
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].sku, 'NS-OC-1HDMIOUT-2.0-H');
  assert.equal(parsed[0].metadata?.skuErp, 'NS-OC-1HDMIOUT-2.0-H');
  assert.equal(parsed[0].price, 16251000);

  assert.equal(parsed[1].sku, 'RCV-261009-NOVANV7-01');
  assert.equal(parsed[1].metadata?.skuErp, 'RCV-261009-NOVANV7-01');
  assert.equal(parsed[1].price, 193000);

  assert.equal(parsed[2].sku, 'NS-VP-NOVAPRO-UHD-JR');
  assert.equal(parsed[2].metadata?.skuErp, 'NS-VP-NOVAPRO-UHD-JR');
  assert.equal(parsed[2].price, 83981000);
});

test('Lampro parses shifted master columns via header detection', () => {
  const hdr = new Array(44).fill('');
  hdr[0] = 'No'; hdr[1] = 'MODEL'; hdr[18] = 'PRICE'; hdr[19] = 'SKU ERP'; hdr[21] = 'REFRESH RATE'; hdr[43] = 'SKU';
  const row = new Array(44).fill('');
  row[0] = '1'; row[1] = 'Lampro Module'; row[2] = 'Indoor'; row[3] = 'Lampro P4 Pro'; row[4] = '16x32cm';
  row[15] = 'Rp217,910'; row[18] = 'Rp247,000'; row[19] = 'MOD-260927-LPP4PRO-01'; row[21] = '7680'; row[43] = 'LAM-IN-P4-PRO';
  const [item] = context.parse('lampro', Papa.unparse([['No', 'Type'], [''], hdr, ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Hpp'], row]));
  assert.equal(item.price, 247000);
  assert.equal(item.metadata.hpp, 217910);
  assert.equal(item.metadata.skuErp, 'MOD-260927-LPP4PRO-01');
  assert.equal(item.sku, 'LAM-IN-P4-PRO');
});

test('Novastar parses shifted 12zNmj columns, strips Apps Script col A, and skips ERROR rows', () => {
  const hdr = new Array(17).fill('');
  hdr[0] = 'function updateKursRMB() {'; hdr[1] = 'MODEL'; hdr[2] = 'DESCRIPTION';
  hdr[5] = 'SKU ERP'; hdr[6] = 'SKU'; hdr[14] = 'Capital/HPP'; hdr[15] = 'PROFIT'; hdr[16] = 'SELLING PRICE/\nCash price';

  const rowOk = new Array(17).fill('');
  rowOk[0] = 'var cell = sheet.getRange("B2");';
  rowOk[1] = 'Novastar NV7508 Receiving Card';
  rowOk[2] = 'Receiving Card';
  rowOk[5] = 'NS-RC-DH7508-8P';
  rowOk[6] = 'NS-RC-NV7508-8P';
  rowOk[14] = 'Rp163,331';
  rowOk[15] = '17%';
  rowOk[16] = 'Rp192,000';

  const rowErr = new Array(16).fill('');
  rowErr[0] = 'Novastar';
  rowErr[1] = 'NovaStar H Series 180 W Power Supply';
  rowErr[2] = 'Power Supply';
  rowErr[5] = 'BELUM ADA DI ERP';
  rowErr[6] = 'NS-PSU-H180W';
  rowErr[14] = 'ERROR';
  rowErr[15] = '25%';

  const parsed = context.parse('novastar', Papa.unparse([hdr, rowOk, rowErr]));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].price, 192000);
  assert.equal(parsed[0].metadata?.capitalHpp, 163331);
  assert.equal(parsed[0].metadata?.skuErp, 'RCV-261009-NOVANV7-01');
  assert.equal(parsed[0].description, 'Novastar Novastar NV7508 Receiving Card Receiving Card');
});

test('LED Rental keeps ERP SKU mapping while taking live Google Sheet cash and credit prices', () => {
  const mavenCsv = Papa.unparse([
    ['NO', 'PICTURE', 'BRAND', 'TYPE', 'CURVE', 'SIZE', 'HARA KREDIT ', 'HARGA CASH', 'DESKRIPSI'],
    ['1', '', 'Unilumin Lampro', 'MAVEN P3.9 OUTDOOR', 'No Curve', '1000x500', 'Rp13.200.000', 'Rp12.000.000', 'Maven P3.9 Outdoor'],
  ]);
  const [mavenItem] = context.parse('mvg_rental_maven', mavenCsv);
  assert.equal(mavenItem.sku, 'RNT-260927-LEDREN-09');
  assert.equal(mavenItem.metadata.skuErp, 'RNT-260927-LEDREN-09');
  assert.equal(mavenItem.metadata.legacySku, 'RNT-MVN-1');
  assert.equal(mavenItem.price, 12000000);
  assert.equal(mavenItem.metadata.hargaCash, 12000000);
  assert.equal(mavenItem.metadata.hargaKredit, 13200000);

  const qiangliCsv = Papa.unparse([
    ['NO', 'PICTURE', 'BRAND', 'TYPE', 'CURVE', 'SIZE', 'HARGA KREDIT', 'HARGA CASH', 'DESKRIPSI'],
    ['1', '', 'QiangLi', 'MAVIC P3.9 Outdoor', 'No', '1000x500', 'Rp13.200.000', 'Rp12.000.000', 'MAVIC P3.9 OUTDOOR'],
  ]);
  const [qiangliItem] = context.parse('mvg_rental_qiangli', qiangliCsv);
  assert.equal(qiangliItem.sku, 'RNT-QL-1');
  assert.equal(qiangliItem.metadata.skuErp, 'RNT-QL-1');
  assert.equal(qiangliItem.price, 12000000);
  assert.equal(qiangliItem.metadata.hargaKredit, 13200000);
});

test('Modern Moka SFX headers parse SKU ERP and PRICE without reading Foto column', () => {
  const mokaCsv = Papa.unparse([
    ['No.', 'SKU ERP', 'Foto', 'Nama Produk', 'PRICE', 'DESKRIPSI', 'CATEGORY'],
    ['1', 'SFX-260727-HZN-01', '', 'Hazer 1500W', 'Rp 2.850.000', 'Mesin kabut panggung', 'HAZER'],
  ]);
  const parsed = context.parse('mvg_moka_effect', mokaCsv);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].sku, 'SFX-260727-HZN-01');
  assert.equal(parsed[0].metadata.skuErp, 'SFX-260727-HZN-01');
  assert.equal(parsed[0].price, 2850000);
  assert.equal(parsed[0].model, 'Hazer 1500W');
});

test('Shifted 68-column master sheet resolves Qiangli and Instalasi LED headers accurately', () => {
  const hdr = new Array(68).fill('');
  hdr[0] = 'No'; hdr[1] = 'MODEL'; hdr[2] = 'TYPE'; hdr[3] = 'DETAIL'; hdr[4] = 'SIZE';
  hdr[14] = 'CAPITAL +'; hdr[16] = 'FORMULA'; hdr[17] = 'PRICE'; hdr[18] = 'SKU ERP'; hdr[20] = 'REFRESH RATE';
  hdr[57] = 'PRICE WALLMOUNT'; hdr[60] = 'PKT SKU ERP'; hdr[61] = 'PRICE WITH CABINET'; hdr[64] = 'FNC SKU ERP';
  hdr[67] = 'SKU';

  const row = new Array(68).fill('');
  row[0] = '1'; row[1] = 'Q2 Pro'; row[2] = 'Indoor'; row[3] = 'Qiangli Q2 Pro Indoor'; row[4] = '320x160';
  row[14] = 'Rp420.000'; row[16] = '13%'; row[17] = 'Rp495.000'; row[18] = 'QL-MOD-Q2PRO-IN'; row[20] = '3840Hz';
  row[57] = 'Rp8.500.000'; row[60] = 'PKT-IN-Q2PRO'; row[61] = 'Rp11.900.000'; row[64] = 'FNC-IN-Q2PRO';
  row[67] = 'QL-Q2PRO-IN';

  const csv = Papa.unparse([hdr, row]);
  const qiangli = context.parse('qiangli', csv);
  assert.equal(qiangli.length, 1);
  assert.equal(qiangli[0].sku, 'QL-Q2PRO-IN');
  assert.equal(qiangli[0].metadata.skuErp, 'QL-MOD-Q2PRO-IN');
  assert.equal(qiangli[0].price, 495000);
  assert.equal(qiangli[0].metadata.hpp, 420000);
  assert.equal(qiangli[0].refreshRate, '3840Hz');

  const inst = context.parse('mvg_instalasi_led', csv);
  assert.equal(inst.length, 2);
  assert.equal(inst[0].sku, 'PKT-IN-Q2PRO');
  assert.equal(inst[0].price, 8500000);
  assert.equal(inst[1].sku, 'FNC-IN-Q2PRO');
  assert.equal(inst[1].price, 11900000);
});
