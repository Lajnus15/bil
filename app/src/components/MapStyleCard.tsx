/** Mer → Karta: välj bakgrundskarta. Förhandsbild från varje stil (centrala Stockholm). */
import { Card } from './ui';
import { IconCheck } from './icons';
import { project } from '../lib/tiles';
import { mapStyle, resolveStyle, setMapStyle, STYLE_CHOICES, STYLES, tileUrlFor, type MapStyle } from '../lib/maptiles';

const Z = 14;
const [PX, PY] = project(59.3326, 18.0649, Z).map((v) => Math.floor(v / 256));

const RP = 'strict-origin-when-cross-origin';

/** Förhandsbild: kartbit (och namnlager om stilen har ett). */
function Preview({ style, cls = '' }: { style: Exclude<MapStyle, 'auto'>; cls?: string }) {
  return (
    <span class={`map-style-layer ${cls}`}>
      <img src={tileUrlFor(style, Z, PX, PY)} alt="" loading="lazy" referrerpolicy={RP} />
      {STYLES[style].labels && <img src={tileUrlFor(style, Z, PX, PY, 'labels')} alt="" loading="lazy" referrerpolicy={RP} />}
    </span>
  );
}

export function MapStyleCard() {
  const cur = mapStyle.value;
  return (
    <Card title="Karta">
      <p class="hint">Bakgrundskartan för resor, platser och miniatyrer. Valet gäller den här enheten.</p>
      <div class="map-styles" role="radiogroup" aria-label="Kartstil">
        {STYLE_CHOICES.map(([k, label, desc]) => (
          <button key={k} role="radio" aria-checked={cur === k} class={`map-style ${cur === k ? 'on' : ''}`} onClick={() => setMapStyle(k)}>
            <span class="map-style-img">
              {k === 'auto' ? (
                <><Preview style={resolveStyle('auto', false)} /><Preview style={resolveStyle('auto', true)} cls="half" /></>
              ) : <Preview style={k} />}
              {cur === k && <span class="map-style-check"><IconCheck size={16} /></span>}
            </span>
            <span class="map-style-label">{label}</span>
            <span class="map-style-desc">{desc}</span>
          </button>
        ))}
      </div>
      <p class="small muted">Kartor © Esri och © OpenStreetMap-bidragsgivare.</p>
    </Card>
  );
}
