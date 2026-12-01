// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import StudioTranscriptCueText from './StudioTranscriptCueText';

afterEach(cleanup);

describe('private imported transcript reference', () => {
  it('preserves short text and does not render an unnecessary toggle', () => {
    render(<StudioTranscriptCueText text="Referencia breve" turnNumber={2}/>);
    expect(screen.getByText('Referencia breve')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('expands and collapses the exact original text with an accessible control', () => {
    const text = 'Referencia privada. '.repeat(20) + 'Texto final.';
    render(<StudioTranscriptCueText text={text} turnNumber={2}/>);
    const toggle = screen.getByRole('button', {name:'Ver texto completo del turno 2'});
    const reference = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(reference.textContent).toBe(text.slice(0,200)+'…');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(reference.textContent).toBe(text);
    expect(screen.getByRole('button',{name:'Reducir texto del turno 2'}).getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(reference.textContent).toBe(text.slice(0,200)+'…');
  });

  it('keeps changed private text collapsed and toggles only the requested row', () => {
    const first = 'A'.repeat(250);
    const second = 'B'.repeat(250);
    const replacement = 'C'.repeat(250);
    const {rerender} = render(<><StudioTranscriptCueText text={first} turnNumber={1}/><StudioTranscriptCueText text={second} turnNumber={2}/></>);
    const firstToggle = screen.getByRole('button',{name:'Ver texto completo del turno 1'});
    const secondToggle = screen.getByRole('button',{name:'Ver texto completo del turno 2'});
    expect(firstToggle.getAttribute('aria-controls')).not.toBe(secondToggle.getAttribute('aria-controls'));
    fireEvent.click(firstToggle);
    expect(screen.getByText(first)).toBeTruthy();
    expect(screen.getByText(second.slice(0,200)+'…')).toBeTruthy();
    rerender(<><StudioTranscriptCueText text={replacement} turnNumber={1}/><StudioTranscriptCueText text={second} turnNumber={2}/></>);
    expect(screen.getByText(replacement.slice(0,200)+'…')).toBeTruthy();
    expect(screen.queryByText(first)).toBeNull();
    expect(screen.getByRole('button',{name:'Ver texto completo del turno 1'}).getAttribute('aria-expanded')).toBe('false');
  });
});
