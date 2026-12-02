#!/usr/bin/env python3
"""DER exacto por intervalos, sin collar y con solapamientos; IDs anónimos."""
import argparse, json, math
from pathlib import Path
from collections import defaultdict

def read_rttm(path):
    path=Path(path)
    if path.stat().st_size>1_000_000: raise ValueError('RTTM supera 1 MB')
    rows=[]; source=None
    for line in path.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'): continue
        f=line.split()
        if len(f)!=10 or f[0]!='SPEAKER': raise ValueError('RTTM inválido')
        key=(f[1],f[2]); source=source or key
        if source!=key: raise ValueError('Solo una fuente y canal')
        s,d=float(f[3]),float(f[4])
        if not math.isfinite(s+d) or s<0 or d<=0 or s+d>3600: raise ValueError('Tiempo inválido')
        rows.append((round(s*1000),round((s+d)*1000),f[7]))
    if len(rows)>10000 or any(e<=s for s,e,_ in rows): raise ValueError('Intervalos inválidos o excesivos')
    return rows

def score(ref,hyp):
    rids=sorted({x[2] for x in ref}); hids=sorted({x[2] for x in hyp})
    if not rids or len(rids)>12 or len(hids)>20: raise ValueError('Límites: 1–12 voces de referencia y hasta 20 predichas')
    ri={x:i for i,x in enumerate(rids)}; hi={x:i for i,x in enumerate(hids)}
    events=defaultdict(list)
    for tag,rows in enumerate((ref,hyp)):
        for s,e,id in rows: events[s].append((tag,id,1)); events[e].append((tag,id,-1))
    active=[defaultdict(int),defaultdict(int)]; intervals=[]; prev=0
    matrix=[[0]*len(rids) for _ in hids]; ref_time=miss=fa=0
    for t, changes in sorted(events.items()):
        d=t-prev; R=set(active[0]); H=set(active[1]); prev=t
        if d and (R or H):
            ref_time+=len(R)*d; miss+=max(0,len(R)-len(H))*d; fa+=max(0,len(H)-len(R))*d
            intervals.append((d,R,H))
            for h in H:
                for r in R: matrix[hi[h]][ri[r]]+=d
        for tag,id,delta in changes:
            active[tag][id]+=delta
            if not active[tag][id]: del active[tag][id]
    if not ref_time: raise ValueError('Sin habla de referencia')
    dp={0:(0,())}
    for row in matrix:
        nxt={mask:(v,assign+(-1,)) for mask,(v,assign) in dp.items()}
        for mask,(v,assign) in dp.items():
            for j,w in enumerate(row):
                if mask>>j&1 or not w: continue
                key=mask|1<<j; val=v+w
                if key not in nxt or val>nxt[key][0]: nxt[key]=(val,assign+(j,))
        dp=nxt
    _,assignment=max(dp.values(),key=lambda p:p[0]); mapping={hids[i]:rids[j] for i,j in enumerate(assignment) if j>=0}
    confusion=sum((min(len(R),len(H))-sum(mapping.get(h) in R for h in H))*d for d,R,H in intervals)
    return dict(der_percent=round(100*(miss+fa+confusion)/ref_time,4),missed_seconds=miss/1000,false_alarm_seconds=fa/1000,confusion_seconds=confusion/1000,reference_speaker_seconds=ref_time/1000,reference_groups=len(rids),predicted_groups=len(hids),optimal_mapping=mapping)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('reference');p.add_argument('prediction');a=p.parse_args()
    print(json.dumps(score(read_rttm(a.reference),read_rttm(a.prediction)),ensure_ascii=False,indent=2))
