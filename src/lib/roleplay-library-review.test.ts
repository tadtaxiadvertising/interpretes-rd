import { describe, expect, it } from 'vitest';
import { libraryReviewFindings } from './roleplay-library-review';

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
