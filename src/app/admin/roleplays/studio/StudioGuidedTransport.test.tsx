// @vitest-environment jsdom
import { cleanup,render,screen,fireEvent } from '@testing-library/react';
import { afterEach,describe,it,expect,vi } from 'vitest';
import { StudioGuidedTransport } from './StudioGuidedTransport';
afterEach(cleanup);
describe('guided transport',()=>{
 it('delegates explicit actions and clamps jumps to the recording',()=>{
  const onPlay=vi.fn(),onPause=vi.fn(),onSeek=vi.fn();
  render(<StudioGuidedTransport duration={12} playhead={2} disabled={false} onPlay={onPlay} onPause={onPause} onSeek={onSeek}/>);
  fireEvent.click(screen.getByRole('button',{name:'Retroceder 5 segundos'}));expect(onSeek).toHaveBeenCalledWith(0);
  fireEvent.click(screen.getByRole('button',{name:'Avanzar 5 segundos'}));expect(onSeek).toHaveBeenCalledWith(7);
  fireEvent.click(screen.getByRole('button',{name:'Reproducir grabación original'}));expect(onPlay).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button',{name:'Pausar reproducción'}));expect(onPause).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('slider'),{target:{value:'8'}});expect(onSeek).toHaveBeenCalledWith(8);
 });
 it('blocks new playback and seeking during a protected operation but permits pause',()=>{
  render(<StudioGuidedTransport duration={12} playhead={2} disabled onPlay={vi.fn()} onPause={vi.fn()} onSeek={vi.fn()}/>);
  expect(screen.getByRole('button',{name:'Reproducir grabación original'})).toHaveProperty('disabled',true);
  expect(screen.getByRole('slider')).toHaveProperty('disabled',true);
  expect(screen.getByRole('button',{name:'Pausar reproducción'})).toHaveProperty('disabled',false);
 });
});
