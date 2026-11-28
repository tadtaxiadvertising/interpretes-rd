import { describe, expect, it } from 'vitest';
import { libraryReviewFindings, libraryAssignmentPreviewState } from './roleplay-library-review';

const complete = { title:'Consulta', studioTurn:1, studioSpeaker:'speaker_1', studioLanguage:'en', scriptPrompt:'Interpreta la intervención.' };

describe('advisory library metadata review', () => {
  it('accepts explicit language and known generic speaker codes without inferring a role', () => {
    expect(libraryReviewFindings(complete)).toEqual([]);
    expect(libraryReviewFindings({...complete,studioSpeaker:'speaker_1',studioLanguage:'es'})).toEqual([]);
  });
  it('distinguishes missing historical metadata from mixed or unknown language', () => {
    expect(libraryReviewFindings({...complete,studioTurn:null,studioSpeaker:null,studioLanguage:null}).map(f=>f.code)).toEqual(['metadata']);
    expect(libraryReviewFindings({...complete,studioLanguage:'mixed'})).toEqual([{code:'language',message:'Idioma mixto registrado. Comprueba si la intervención necesita separación.'}]);
    expect(libraryReviewFindings({...complete,studioSpeaker:'unknown',studioLanguage:null}).map(f=>f.code)).toEqual(['speaker','language']);
  });
  it('reports empty titles and optional instructions without altering the source', () => {
    const scenario = {...complete,title:' ',scriptPrompt:null};
    expect(libraryReviewFindings(scenario).map(f=>f.code)).toEqual(['title','instructions']);
    expect(scenario.title).toBe(' ');
    expect(scenario.scriptPrompt).toBeNull();
  });
});

describe('assignment preview navigation', () => {
  const links = [{audioUrl:'https://storage.invalid/one'}, {audioUrl:'https://storage.invalid/two'}];
  it('allows opening the form for legacy audio and configured private audio, without certifying files', () => {
    expect(libraryAssignmentPreviewState(links,'legacy',false)).toEqual({total:2,linkCount:2,missingCount:0,status:'open-form'});
    expect(libraryAssignmentPreviewState(links,'private',true).status).toBe('open-form');
    expect(libraryAssignmentPreviewState(links,'private',false).status).toBe('private-disabled');
  });
  it('prioritizes missing links and never opens the form with no scenarios', () => {
    expect(libraryAssignmentPreviewState([links[0],{audioUrl:null}],'private',false)).toEqual({total:2,linkCount:1,missingCount:1,status:'missing-links'});
    expect(libraryAssignmentPreviewState([{audioUrl:''}],'legacy',true).status).toBe('missing-links');
    expect(libraryAssignmentPreviewState([],'legacy',true).status).toBe('missing-links');
  });
});
