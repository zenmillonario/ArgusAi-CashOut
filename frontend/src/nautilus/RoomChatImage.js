import React, { useEffect, useRef, useState } from 'react';

// Chat polling never carries image bytes. Load only images in/near the visible
// message list; a stable key preserves the object URL across text polls.
export default function RoomChatImage({ message, loadImage }) {
  const host = useRef(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (visible || !host.current || typeof IntersectionObserver !== 'function') return undefined;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { root: host.current.closest('.nw-chat-messages'), rootMargin: '80px' });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !loadImage) return undefined;
    const controller = new AbortController();
    let objectUrl = '';
    setUrl(''); setError(false);
    loadImage(message.id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [visible, loadImage, message.id, retry]);
  return <div ref={host} className="nw-room-image">
    {url ? <button type="button" className={expanded ? 'nw-room-image-open' : ''} aria-expanded={expanded} onClick={() => setExpanded(value => !value)} title={expanded ? 'Reduce image' : 'Enlarge image'}>
      <img src={url} alt={message.content ? 'Shared image: '+message.content : 'Image shared in this room'} />
      <span>{expanded ? 'Reduce' : 'Enlarge'}</span>
    </button> : <button type="button" className="nw-room-image-load" disabled={!loadImage || (visible && !error)} onClick={() => { setVisible(true); setRetry(value => value+1); }}>
      {error ? 'Retry image' : visible ? 'Loading image…' : 'View attached image'}
    </button>}
  </div>;
}
