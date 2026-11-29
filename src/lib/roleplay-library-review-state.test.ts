import { describe, expect, it } from 'vitest';
import { deriveLibraryReviewState, resolveLibraryReviewSelection } from './roleplay-library-review-state';

describe('library review state', () => {
  it('keeps editorial advisories independent and excludes failed media from checks and completion', () => {
    const scenarios = [
      { title: 'First', available: true, reviewCount: 1 },
      { title: 'Second', available: true },
      { title: 'Third', available: true, reviewCount: 2 },
      { title: 'Missing', available: false },
      { title: 'Pending', available: true },
    ];
    const checked = new Set([0, 2, 3, 99]);
    const failed = new Set([2, 3, 99]);
    const finished = new Set([0, 1, 2, 3, 99]);
    const result = deriveLibraryReviewState(scenarios, checked, failed, finished);
    expect(result.indices).toEqual({ all: [0,1,2,3,4], pending:[1,4], checked:[0], advisory:[0,2], audio:[2,3] });
    expect([...result.playableIndices]).toEqual([0,1,4]);
    expect(result.failedIndices).toEqual([2]);
    expect(result.finishedCount).toBe(2);
    expect([...checked]).toEqual([0,2,3,99]);
    expect([...failed]).toEqual([2,3,99]);
    expect([...finished]).toEqual([0,1,2,3,99]);
  });

  it('resolves empty and non-contiguous filtered navigation without wrapping', () => {
    expect(resolveLibraryReviewSelection([], 3)).toEqual({selected:-1,previousIndex:undefined,followingIndex:undefined});
    expect(resolveLibraryReviewSelection([1,4,7], 3)).toEqual({selected:1,previousIndex:undefined,followingIndex:4});
    expect(resolveLibraryReviewSelection([1,4,7], 4)).toEqual({selected:4,previousIndex:1,followingIndex:7});
    expect(resolveLibraryReviewSelection([1,4,7], 7)).toEqual({selected:7,previousIndex:4,followingIndex:undefined});
  });

  it('maintains a complete disjoint status partition for a sixty-scenario template', () => {
    const scenarios = Array.from({length:60}, (_,index) => ({title:'Scenario '+index,available:index % 5 !== 0,reviewCount:index % 3 === 0 ? 1 : 0}));
    const checked = new Set([1,2,3,4,5,6]);
    const failed = new Set([2,7,8]);
    const result = deriveLibraryReviewState(scenarios,checked,failed,new Set([1,2,7,9]));
    const partition = [...result.indices.checked,...result.indices.pending,...result.indices.audio];
    expect(partition.sort((a,b) => a-b)).toEqual(result.indices.all);
    expect(result.indices.checked).toEqual([1,3,4,6]);
    expect(result.indices.audio).toHaveLength(15);
    expect(result.indices.pending).toHaveLength(41);
    expect(result.indices.advisory).toHaveLength(20);
    expect(result.finishedCount).toBe(2);
  });
});
