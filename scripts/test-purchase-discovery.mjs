import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  return next(specifier === './date-picker-utils' ? './date-picker-utils.ts' : specifier, context);
} });
const { purchasePeriod } = await import('../src/lib/date/purchase-period.ts');
import { formatQuantity, formatUnitRate, normalizedQuantity, standardFactor } from '../src/lib/sops/costing/units.ts';

test('relative dates use the supplied Indian business date and include both end points', () => {
  const today='2026-11-30';
  for(const [query,start,end] of [
    ['24th November','2026-11-24','2026-11-24'],['24/11/2026','2026-11-24','2026-11-24'],
    ['Last Monday','2026-11-23','2026-11-23'],['last 7 days','2026-11-24',today],
    ['last 30 days','2026-11-01',today],['last month','2026-10-01','2026-10-31'],['this month','2026-11-01',today],
    ['today',today,today],['yesterday','2026-11-29','2026-11-29'],['आज',today,today],
    ['23 November to 24 November','2026-11-23','2026-11-24']
  ]) assert.deepEqual(purchasePeriod(query,today),[start,end],query);
  for(const input of ['31/11/2026','Paneer','₹8,100','PO-24','last 0 days']) assert.equal(purchasePeriod(input,today),null);
});
test('stock formatting and comparisons preserve human-readable units and small quantities',()=>{
  for(const [n,u,expected] of [[22500,'g','22.5 kg'],[12000,'g','12 kg'],[1000,'g','1 kg'],[1500,'g','1.5 kg'],
    [750,'g','750 g'],[5000,'ml','5 L'],[1250,'ml','1.25 L'],[250,'ml','250 ml'],[50,'pcs','50 pcs'],
    [0,'kg','0 kg'],[1000,'kg','1 t'],[.000001,'kg','0.000001 kg']]) assert.equal(formatQuantity(n,u),expected);
  assert.equal(formatQuantity(22500,'ग्रा','hi'),'22.5 किग्रा');
  assert.equal(standardFactor('g','btl'),undefined);
  assert.equal(standardFactor('g','ml'),undefined);
  assert.equal(normalizedQuantity(1,'kg'),normalizedQuantity(1000,'g'));
  assert.equal(formatUnitRate(.004,'g'),'₹0.004/g');
});
