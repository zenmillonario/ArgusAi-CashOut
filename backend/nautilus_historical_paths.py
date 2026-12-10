"""Pure read-only historical *illustration* fan for Nautilus.

This is not a BTC forecast, calibrated probability, Kalshi win estimate,
strategy signal, or input to entry/exit. Every conditional path transposes
actual earlier contiguous completed 1m price changes to the current display
origin; no future market observations or trade instructions are invented.
"""
from __future__ import annotations
import math


def historical_scenario_fan(completed, *, source_ts, btc, e9, ticker, close_ts,
                            observed_ema9_slope_per_min=None):
    if not (ticker and close_ts and isinstance(source_ts,(int,float)) and
            isinstance(btc,(int,float)) and btc>0 and
            isinstance(e9,(int,float)) and e9>0 and
            source_ts < close_ts <= source_ts+900):
        return {'status':'UNAVAILABLE','reason':'No current Kalshi contract and BTC/EMA9 anchor'}
    # Deterministic windows of *completed* source candles, never the unfinished bar.
    windows=[]
    for i in range(0,len(completed)-15,6):
        seg=completed[i:i+16]
        if not all(isinstance(b.get('time'),(int,float)) and isinstance(b.get('close'),(int,float))
                   and math.isfinite(b['close']) and b['close']>0 for b in seg):
            continue
        if any(abs(seg[j]['time']-seg[j-1]['time']-60)>1e-6 for j in range(1,16)):
            continue
        if seg[-1]['time']+60>source_ts:continue
        windows.append(seg)
    # Retain distinct source windows; never retrofit a future peak.
    if len(windows)<2:
        return {'status':'UNAVAILABLE','reason':'Insufficient contiguous recorded BTC history for analog illustrations'}
    windows=windows[-10:]
    deltas=[seg[-1]['close']-seg[0]['close'] for seg in windows]
    rolling_move=completed[-1]['close']-completed[max(0,len(completed)-4)]['close']
    tendency=1 if rolling_move>=0 else -1
    threshold=max(10.0, sum(abs(v) for v in deltas)/len(deltas)*0.15)
    paths=[]
    for k,seg in enumerate(windows):
        net=seg[-1]['close']-seg[0]['close']
        family='ROTATION_STALL' if abs(net)<threshold else 'CONTINUATION' if net*tendency>=0 else 'REVERSAL'
        pts=[];ema=e9;anchor=seg[0]['close']
        for j,bar in enumerate(seg):
            future=btc+(bar['close']-anchor)
            if j:ema=ema+(2.0/10)*(future-ema)
            pts.append({'time':source_ts+j*60,'btc':max(1.0,future),'e9':max(1.0,ema)})
        path={'id':f'HISTORICAL_{int(seg[0]["time"])}_{k}',
              'family':family,'conditional':True,'points':pts,
              'historical_source_start_ts':seg[0]['time'],
              'historical_source_end_ts':seg[-1]['time']+60,
              'probability':None,'execution_authority':False}
        # Nautilus already has a provenance-checked *yellow historical
        # reference* renderer. Supply its factual eligibility metadata. A
        # reference must finish before the present Kalshi contract opened;
        # current-contract or forming candles can never be a reference.
        if seg[-1]['time']+60<=close_ts-900:
            path.update({'reference_ids':[f'COINBASE_COMPLETED_{int(b["time"])}' for b in seg],
                'reference_start_ts':seg[0]['time'],
                'reference_end_ts':seg[-1]['time']+60,
                'reference_known_by_ts':source_ts,
                'reference_alignment':'PROFILE_START_AT_ISSUE_TIME',
                'reference_duration_seconds':900,
                'time_stretched':False,'repeated':False})
        paths.append(path)
    # A signed current EMA9 slope is evidence for selecting the closest
    # already drawn historical line. It is display-only and does not supply
    # a new forecast, a MAIN entry, or an engine-featured pattern.
    slope=observed_ema9_slope_per_min
    observed=None
    if isinstance(slope,(int,float)) and math.isfinite(slope):
        observed={'ema9_direction':'UP' if slope>0 else 'DOWN' if slope<0 else 'FLAT',
                  'ema9_slope_per_min':float(slope),
                  'source':'LATEST_TWO_CONTIGUOUS_COMPLETED_COINBASE_EMA9_BARS',
                  'execution_authority':False}
    return {'version':'LOOKING_GLASS_V3_ROLLING_PHYSICAL','observations':observed,
            'status':'PARTIAL',
            'reason':'HISTORICAL SHAPES · NOT PRICE PREDICTIONS · DISPLAY ONLY',
            'ticker':ticker,'close_ts':close_ts,'source_ts':source_ts,
            'valid_until':source_ts+3.0,
            'horizon_mode':'ROLLING_PHYSICAL','projection_scope':'BTC_EMA9_PHYSICAL_ONLY',
            'horizon_seconds':900,'horizon_end_ts':source_ts+900,
            'execution_authority':False,'probabilities_calibrated':False,
            'active_pattern':None,'research':{'as_issued':[]},
            'paths':paths}
