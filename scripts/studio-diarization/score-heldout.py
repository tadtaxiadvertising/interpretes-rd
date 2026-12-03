#!/usr/bin/env python3
"""Fixed release gates; report failures rather than choosing a threshold on held-out data."""
import json
from pathlib import Path
from evaluar import read_rttm,score
def evaluate():
    rows=[]
    for dialogue in ('billing','delivery'):
        for mode in ('clean','rapid','phone'):
            name=f'heldout-{dialogue}-{mode}'
            ref=read_rttm(name+'.rttm')
            baseline=score(ref,read_rttm('change-'+name+'.baseline.rttm'))
            candidate=score(ref,read_rttm('change-'+name+'.0.55.rttm'))
            secondary=score(ref,read_rttm('change-'+name+'.0.65.rttm'))
            limit=20 if mode=='phone' else 10
            passes=candidate['der_percent']<=limit and candidate['predicted_groups']==3 and candidate['der_percent']<=baseline['der_percent']+2
            rows.append(dict(case=name,baseline=baseline,candidate=candidate,secondary=secondary,limit=limit,passes=passes))
    report=dict(cases=rows,passes=sum(r['passes'] for r in rows),total=len(rows),release_gate=all(r['passes'] for r in rows))
    Path('heldout-report.json').write_text(json.dumps(report,indent=2))
    print('HELDOUT_REPORT '+json.dumps(report,separators=(',',':')))
if __name__=='__main__':evaluate()
