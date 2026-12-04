import {describe,it,expect,vi} from 'vitest';
import {makePrivateClinicalReference,makePrivateGroupClinicalReference,privateClinicalObjectPath} from './private-clinical-reference';
import {resolveInvitationBaseAudioUrl} from './invitation-base-audio';
import {resolveAdminBaseAudioPlaybackUrl} from './admin-base-audio-playback';

const path='base/bulk-123e4567-e89b-12d3-0456-426614174000/0.wav';
const reference='private-'+path;
describe('private group audio reference',()=>{
  it('maps the exact group namespace and preserves legacy individual v4 references',()=>{
    expect(makePrivateGroupClinicalReference(path)).toBe(reference);
    expect(privateClinicalObjectPath(reference)).toBe(path);
    expect(makePrivateClinicalReference('123e4567-e89b-42d3-a456-426614174000',0,'mp3')).toBe('private-base/123e4567-e89b-42d3-a456-426614174000/0.mp3');
    expect(()=>makePrivateClinicalReference('bulk-123e4567-e89b-12d3-0456-426614174000',0,'wav')).toThrow();
  });
  it('rejects noncanonical paths, traversal, invalid order, query and trailing newline',()=>{
    for(const bad of [path+'?token=old',path+'\n',path.replace('/0.wav','/../0.wav'),path.replace('/0.wav','/25.wav'),
      path.replace('/0.wav','/00.wav'),path.replace('.wav','.ogg'),path.replace('bulk-',''),path.replace('123e','123E')]){
      expect(()=>makePrivateGroupClinicalReference(bad)).toThrow();
      expect(privateClinicalObjectPath('private-'+bad)).toBeNull();
    }
  });
  it('uses existing authorized playback resolvers, never returning the internal reference itself',async()=>{
    const sign=vi.fn().mockResolvedValue('https://signed.example/fixture');
    expect(await resolveInvitationBaseAudioUrl({baseAudioUrl:reference,baseAudioPath:reference},undefined,sign)).toBe('https://signed.example/fixture');
    expect(sign).toHaveBeenCalledWith(reference,3600);
    expect(await resolveAdminBaseAudioPlaybackUrl(reference,undefined,sign)).toBe('https://signed.example/fixture');
    expect(sign).toHaveBeenCalledWith(reference);
    sign.mockClear();
    expect(await resolveInvitationBaseAudioUrl({baseAudioUrl:reference,baseAudioPath:path},undefined,sign)).toBeNull();
    expect(sign).not.toHaveBeenCalled();
    sign.mockRejectedValue(new Error('unavailable'));
    expect(await resolveInvitationBaseAudioUrl({baseAudioUrl:reference},undefined,sign)).toBeNull();
    expect(await resolveAdminBaseAudioPlaybackUrl(reference,undefined,sign)).toBeNull();
  });
});
