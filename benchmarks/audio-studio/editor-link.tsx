import type { AnchorHTMLAttributes } from 'react';
// Exercise real click handlers, but never navigate to a production route.
export default function EditorLink({href,onClick,prefetch: _prefetch,...props}: AnchorHTMLAttributes<HTMLAnchorElement> & {prefetch?:boolean}) {
  return <a {...props} href={href} onClick={event=>{onClick?.(event);event.preventDefault();}}/>;
}
