import { useEffect, useMemo, useState } from 'react';
import { listAssets, PH_CATEGORIES, PH_RESOLUTIONS, type PhAsset, type PhKind, type PhResolution } from '../lib/polyhaven';
import { Segmented } from './controls';

const PAGE = 60;

/**
 * Browses Poly Haven's HDRIs or textures. Choosing one calls `onPick`, which downloads the files
 * (reporting progress) and applies them; the dialog stays open so other choices can be compared.
 */
export function PolyHavenBrowser({
  kind,
  current,
  resolution,
  onResolution,
  onPick,
  onClose,
}: {
  kind: PhKind;
  current: string | null;
  resolution: PhResolution;
  onResolution: (r: PhResolution) => void;
  onPick: (a: PhAsset, res: PhResolution, progress: (f: number) => void) => Promise<void>;
  onClose: () => void;
}) {
  const [assets, setAssets] = useState<PhAsset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState(PH_CATEGORIES[kind][0][0]);
  const [stars, setStars] = useState(() => loadStars(kind));
  const toggleStar = (id: string) =>
    setStars((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveStars(kind, next);
      return next;
    });
  // Starred sits next to All; the categories follow.
  const filters: [string, string][] = [PH_CATEGORIES[kind][0], ['starred', `Starred${stars.size ? ` (${stars.size})` : ''}`], ...PH_CATEGORIES[kind].slice(1)];
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState<{ id: string; f: number } | null>(null);

  useEffect(() => {
    listAssets(kind).then(setAssets, (e) => setError(`The Poly Haven library could not be loaded. ${(e as Error).message ?? ''}`));
  }, [kind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const matches = useMemo(() => {
    if (!assets) return [];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return assets.filter((a) => {
      if (category === 'starred' && !stars.has(a.id)) return false;
      if (!words.length && category !== 'all' && category !== 'starred' && !a.categories.includes(category)) return false;
      const text = `${a.name} ${a.id} ${a.tags.join(' ')} ${a.categories.join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [assets, category, query, stars]);

  useEffect(() => setShown(PAGE), [category, query]);

  const pick = async (a: PhAsset) => {
    if (busy) return;
    setError(null);
    setBusy({ id: a.id, f: 0 });
    try {
      await onPick(a, resolution, (f) => setBusy({ id: a.id, f }));
    } catch (e) {
      setError(`${a.name} could not be downloaded. ${(e as Error).message ?? ''}`);
    } finally {
      setBusy(null);
    }
  };

  const noun = kind === 'hdris' ? 'HDRIs' : 'textures';
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal ph-modal" role="dialog" aria-label={`Poly Haven ${noun}`}>
        <header>
          <h2>Poly Haven {noun}</h2>
          <button className="mini" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="ph-filters">
          <input className="ph-search" type="search" placeholder={`Search ${noun}`} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
          <label className="ph-res">
            Resolution
            <Segmented value={resolution} onChange={onResolution} options={PH_RESOLUTIONS} />
          </label>
        </div>
        <div className="ph-categories">
          {filters.map(([id, label]) => (
            <button key={id} className={`chip ${category === id && (!query || id === 'starred') ? 'active' : ''}`} onClick={() => (setCategory(id), setQuery(''))}>
              {label}
            </button>
          ))}
        </div>
        {error && <p className="ph-error">{error}</p>}
        <div className={`ph-grid ${kind === 'hdris' ? 'wide' : ''}`}>
          {!assets && !error && <p className="hint">Loading the library…</p>}
          {assets && !matches.length && (
            <p className="hint">{category === 'starred' && !query ? `No starred ${noun} yet. Click the star on any of them to keep it here.` : `No ${noun} match this search.`}</p>
          )}
          {matches.slice(0, shown).map((a) => (
            <div key={a.id} className="ph-card">
              <button className={`ph-item ${a.id === current ? 'active' : ''}`} onClick={() => pick(a)} disabled={!!busy && busy.id !== a.id} title={a.name}>
                <img src={a.thumbnail} alt="" loading="lazy" />
                <span className="ph-name">{a.name}</span>
                {a.dimensions && <span className="ph-size">{formatSize(a.dimensions)}</span>}
                {busy?.id === a.id && (
                  <span className="ph-progress">
                    <span style={{ width: `${Math.round(busy.f * 100)}%` }} />
                  </span>
                )}
              </button>
              <button
                className={`ph-star ${stars.has(a.id) ? 'on' : ''}`}
                aria-pressed={stars.has(a.id)}
                title={stars.has(a.id) ? 'Remove from Starred' : 'Add to Starred'}
                onClick={() => toggleStar(a.id)}
              >
                {stars.has(a.id) ? '★' : '☆'}
              </button>
            </div>
          ))}
          {matches.length > shown && (
            <button className="btn ph-more" onClick={() => setShown(shown + PAGE)}>
              Show more ({matches.length - shown} remaining)
            </button>
          )}
        </div>
        <footer>
          <p className="ph-credit">
            {noun[0].toUpperCase() + noun.slice(1)} from{' '}
            <a href="https://polyhaven.com" target="_blank" rel="noreferrer">
              Poly Haven
            </a>
            , released under CC0. Downloads are kept in this browser, so each is fetched once.
          </p>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}

function formatSize([w, h]: [number, number]) {
  const m = (mm: number) => (mm >= 1000 ? `${+(mm / 1000).toFixed(2)} m` : `${Math.round(mm / 10)} cm`);
  return w === h ? m(w) : `${m(w)} × ${m(h)}`;
}

/** Starred assets are a preference of this browser, kept apart from any project. */
const starKey = (kind: PhKind) => `boxart:polyhaven-stars:${kind}`;

function loadStars(kind: PhKind): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(starKey(kind)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveStars(kind: PhKind, stars: Set<string>) {
  try {
    localStorage.setItem(starKey(kind), JSON.stringify([...stars]));
  } catch {
    /* storage unavailable: stars last for this session only */
  }
}
