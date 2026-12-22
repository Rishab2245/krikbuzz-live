import { useRef, useState } from 'react';

/** Accessible tabs (WAI-ARIA pattern): arrow keys move between tabs, Home/End jump. */
export default function Tabs({ id, tabs, panels, scrollable = false }) {
  const [active, setActive] = useState(tabs[0]);
  const refs = useRef({});
  const current = tabs.includes(active) ? active : tabs[0];

  function onKey(e) {
    const i = tabs.indexOf(current);
    let next = null;
    if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
    if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
    if (e.key === 'Home') next = tabs[0];
    if (e.key === 'End') next = tabs[tabs.length - 1];
    if (next) {
      e.preventDefault();
      setActive(next);
      refs.current[next]?.focus();
    }
  }

  return (
    <div className="tabs">
      <div className={`tablist${scrollable ? ' scrollable' : ''}`} role="tablist" aria-label="Match sections" onKeyDown={onKey}>
        {tabs.map((t) => (
          <button
            key={t}
            ref={(el) => { refs.current[t] = el; }}
            type="button"
            role="tab"
            id={`${id}-tab-${t}`}
            aria-selected={t === current}
            aria-controls={`${id}-panel-${t}`}
            tabIndex={t === current ? 0 : -1}
            className="tab"
            onClick={() => setActive(t)}
          >
            {panels[t].label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel-${current}`} aria-labelledby={`${id}-tab-${current}`} className="tabpanel" tabIndex={0}>
        {panels[current].render()}
      </div>
    </div>
  );
}
