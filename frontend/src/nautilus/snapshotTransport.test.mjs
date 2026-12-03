import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSnapshotResponse } from './snapshotTransport.mjs';

test('delta keeps exact history and fresh metadata', () => {
 const prior = {revision:'1', snapshot:{candles:[{time:1},{time:2},{time:3}],quote:{fresh:true},removed:1}};
 const incoming={revision:'2',state:'offline',receivedAt:'x',delta:{base:'1',set:{quote:{fresh:false}},remove:['removed'],arrays:{candles:{drop:1,keep:2,items:[{time:4}]}}}};
 assert.deepEqual(mergeSnapshotResponse(prior,incoming),{revision:'2',state:'offline',receivedAt:'x',snapshot:{candles:[{time:2},{time:3},{time:4}],quote:{fresh:false}}});
 assert.equal(prior.snapshot.candles.length,3);
});
test('unknown revision and invalid splice require full reload',()=>{
 const p={revision:'1',snapshot:{candles:[{}]}};
 assert.throws(()=>mergeSnapshotResponse(p,{revision:'2',delta:{base:'0'}}));
 assert.throws(()=>mergeSnapshotResponse(p,{revision:'2',delta:{base:'1',arrays:{candles:{drop:0,keep:2,items:[]}}}}));
 assert.deepEqual(mergeSnapshotResponse(p,{revision:'3',snapshot:null,state:'offline'}),{revision:'3',snapshot:null,state:'offline'});
});
