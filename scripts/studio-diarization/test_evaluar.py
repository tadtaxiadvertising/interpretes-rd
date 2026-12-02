import unittest
from evaluar import score, read_rttm
from pathlib import Path
class Tests(unittest.TestCase):
 def test_permuted_ids(self):
  self.assertEqual(score([(0,1000,'a'),(1000,2000,'b')],[(0,1000,'y'),(1000,2000,'x')])['der_percent'],0)
 def test_collapse(self):
  self.assertEqual(score([(0,1000,'a'),(1000,2000,'b')],[(0,2000,'x')])['der_percent'],50)
 def test_overlap(self):
  self.assertEqual(score([(0,1000,'a'),(0,1000,'b')],[(0,1000,'x')])['der_percent'],50)
 def test_miss_and_false_alarm(self):
  x=score([(0,1000,'a')],[(500,1500,'x')]);self.assertEqual((x['der_percent'],x['missed_seconds'],x['false_alarm_seconds']),(100,.5,.5))
 def test_reference_files(self):
  for name in ['consecutiva','solapamientos']:
   r=read_rttm(Path(__file__).parent/(name+'.rttm')); self.assertEqual(score(r,r)['der_percent'],0)
if __name__=='__main__':unittest.main()
