import copy
import json
import random
import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nautilus_storage import storage_update

def doc(snapshot, at):
    return dict(_id='BTC15M', snapshot=snapshot, sourceAt=at,
                receivedAt=at+0.1, sessionRunId='synthetic')

def apply(old, pipeline):
    new = copy.deepcopy(old)
    for stage in pipeline:
        for name, expr in stage.get('$set', {}).items():
            if '$literal' in expr:
                value = copy.deepcopy(expr['$literal'])
            else:
                seg, tail = expr['$concatArrays']
                path, start, count = seg['$slice']
                value = old['snapshot'][path.removeprefix('$snapshot.')][start:start+count] + tail['$literal']
            if name.startswith('snapshot.'):
                new['snapshot'][name.split('.',1)[1]] = value
            else:
                new[name] = value
        for name in stage.get('$unset', []):
            new['snapshot'].pop(name.split('.',1)[1], None)
    return new

class StorageTests(unittest.TestCase):
    def setUp(self):
        self.old = doc({'quotes':[{'time':i,'yes_bid':.45,'no_ask':.56} for i in range(4500)],
                        'candles':[{'time':i*60,'close':60000+i} for i in range(500)],
                        'emas':[{'time':i*60,'e9':60000+i,'e30':59900+i} for i in range(500)],
                        'targets':[{'ticker':'X','target':60000}], 'trade':'unchanged', 'obsolete':True},1)

    def check(self,new):
        p=storage_update(self.old,new)
        if p is not None:
            self.assertEqual(apply(self.old,p),new)
            self.assertLess(len(json.dumps(p,separators=(',',':'))),len(json.dumps(new,separators=(',',':'))))
        return p

    def test_rollover_and_literal(self):
        new=copy.deepcopy(self.old);new['sourceAt']=2;new['receivedAt']=2.1
        new['snapshot']['quotes']=new['snapshot']['quotes'][3:]+[{'time':4500+i,'yes_bid':.46,'no_ask':.55} for i in range(3)]
        new['snapshot']['candles'][-1]['close']=60501
        new['snapshot']['note']='$not_a_field';new['snapshot'].pop('obsolete')
        p=self.check(new);self.assertIsNotNone(p)
        self.assertLess(len(json.dumps(p)),2000)

    def test_correction_removal_empty_and_reset(self):
        for field in ('quotes','candles','emas','targets'):
            for change in ([],[{'time':-1}],self.old['snapshot'][field][10:],self.old['snapshot'][field]+self.old['snapshot'][field][:2]):
                new=copy.deepcopy(self.old);new['snapshot'][field]=change;self.check(new)

    def test_random_splices(self):
        rng=random.Random(177)
        for _ in range(100):
            new=copy.deepcopy(self.old);q=new['snapshot']['quotes'];cut=rng.randrange(100);q=q[cut:]
            if rng.random()<.5:q[rng.randrange(len(q))]['yes_bid']=.42
            q+=q[:rng.randrange(20)];new['snapshot']['quotes']=q
            self.check(new)

    def test_identical_data(self):
        new=copy.deepcopy(self.old);new['sourceAt']=2;new['receivedAt']=2.1
        self.assertIsNotNone(self.check(new))

    def test_fail_closed_unsupported(self):
        new=copy.deepcopy(self.old);new['snapshot']['bad.key']=1
        self.assertIsNone(storage_update(self.old,new))
        new=copy.deepcopy(self.old);new['_id']='ETH'
        self.assertIsNone(storage_update(self.old,new))
        new=copy.deepcopy(self.old);new['extra']=1
        self.assertIsNone(storage_update(self.old,new))

    def test_no_patch_when_bigger(self):
        self.assertIsNone(storage_update(doc({},1),doc({},2)))
