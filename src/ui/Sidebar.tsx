import { useRef, useState } from 'react';
import { useStore, type Tab } from '../store';
import type { CameraSpec, FaceId, FinishId, Light, Project, StockId } from '../types';
import { FACE_IDS, FACE_NAMES } from '../types';
import { FINISHES, STOCKS } from '../materials';
import { BUNDLED_TEXTURES, LIGHTING_PRESETS, presetLights } from '../defaults';
import { readFileAsDataUrl, uid } from '../lib/util';
import { kelvinToRgb } from '../lib/util';
import { ColorInput, NumberInput, Row, Section, Segmented, Select, Slider, Toggle } from './controls';
import { LayersPanel } from './LayersPanel';
import { Icons } from './icons';
import { viewport } from './Viewport3D';
import { boxCentreHeight } from '../three/viewport';
import { hdriFile, PH_RESOLUTIONS, textureFiles, textureTint, type PhAsset, type PhResolution } from '../lib/polyhaven';
import { PolyHavenBrowser } from './PolyHavenBrowser';
import { AnimationPanel } from './AnimationPanel';
import { setBoxDimension } from '../actions';

export function Sidebar() {
  const tab = useStore((s) => s.ui.tab);
  const setUi = useStore((s) => s.setUi);
  return (
    <aside className="sidebar">
      <nav className="tabs">
        {(
          [
            ['layers', 'Layers'],
            ['box', 'Box'],
            ['scene', 'Scene'],
            ['lighting', 'Lighting'],
            ['camera', 'Camera'],
            ['animation', 'Animate'],
          ] as [Tab, string][]
        ).map(([id, name]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setUi({ tab: id })}>
            {name}
          </button>
        ))}
      </nav>
      <div className="tab-body">
        {tab === 'layers' && <LayersPanel />}
        {tab === 'box' && <BoxPanel />}
        {tab === 'scene' && <ScenePanel />}
        {tab === 'lighting' && <LightingPanel />}
        {tab === 'camera' && <CameraPanel />}
        {tab === 'animation' && <AnimationPanel />}
      </div>
    </aside>
  );
}

function useEdit() {
  return useStore((s) => s.edit);
}

function BoxPanel() {
  const box = useStore((s) => s.project.box);
  const faces = useStore((s) => s.project.faces);
  const name = useStore((s) => s.project.name);
  const edit = useEdit();
  const setBox = (key: keyof Project['box'], v: number | string) =>
    edit((p) => {
      (p.box as Record<string, unknown>)[key] = v;
    }, { key: `box:${key}` });

  return (
    <div className="panel">
      <Section title="Project">
        <Row label="Name">
          <input className="text" value={name} onChange={(e) => edit((p) => void (p.name = e.target.value), { key: 'name' })} />
        </Row>
      </Section>
      <Section title="Dimensions">
        <Row label="Width" hint="Front face width (X)">
          <NumberInput value={box.width} min={10} max={1000} step={1} unit="mm" onChange={(v) => setBoxDimension('width', v)} />
        </Row>
        <Row label="Height" hint="Front face height (Y)">
          <NumberInput value={box.height} min={10} max={1000} step={1} unit="mm" onChange={(v) => setBoxDimension('height', v)} />
        </Row>
        <Row label="Depth" hint="Side face width (Z)">
          <NumberInput value={box.depth} min={5} max={1000} step={1} unit="mm" onChange={(v) => setBoxDimension('depth', v)} />
        </Row>
        <Row label="Edge radius" hint="Rounding of the folded edges">
          <Slider value={box.bevel} min={0} max={6} step={0.1} unit="mm" precision={1} onChange={(v) => setBox('bevel', v)} />
        </Row>
      </Section>
      <Section title="Board and finish">
        <Row label="Board">
          <Select<StockId> value={box.stock} onChange={(v) => setBox('stock', v)} options={Object.entries(STOCKS).map(([k, s]) => [k as StockId, s.name])} />
        </Row>
        <Row label="Finish">
          <Select<FinishId>
            value={box.finish}
            onChange={(v) =>
              edit((p) => {
                p.box.finish = v;
                p.box.shine = FINISHES[v].shine;
              })
            }
            options={Object.entries(FINISHES).map(([k, s]) => [k as FinishId, s.name])}
          />
        </Row>
        <Row label="Shine" hint="0 is flat matte; 1 is a mirror-like gloss lamination">
          <Slider value={box.shine} min={0} max={1} onChange={(v) => setBox('shine', v)} />
        </Row>
        <Row label="Paper texture">
          <Slider value={box.grain} min={0} max={1} onChange={(v) => setBox('grain', v)} />
        </Row>
        <Row label="Face bowing" hint="Real cartons bow outward slightly between the folds; this catches the light as a photographed box does">
          <Slider value={box.bulge} min={0} max={3} step={0.05} unit="mm" onChange={(v) => setBox('bulge', v)} />
        </Row>
        <Row label="Edge wear">
          <Slider value={box.wear} min={0} max={1} onChange={(v) => setBox('wear', v)} />
        </Row>
      </Section>
      <Section title="Face colours">
        {FACE_IDS.map((id: FaceId) => (
          <Row key={id} label={FACE_NAMES[id]}>
            <ColorInput value={faces[id].bg} onChange={(v) => edit((p) => void (p.faces[id].bg = v), { key: `face:${id}` })} />
          </Row>
        ))}
        <div className="button-row">
          <button
            className="btn"
            onClick={() =>
              edit((p) => {
                for (const id of FACE_IDS) p.faces[id].bg = p.faces.front.bg;
              })
            }
          >
            Use front colour on all faces
          </button>
        </div>
      </Section>
      <BoxTextureSection />
      <Section title="Pose">
        <Row label="Orientation">
          <Segmented
            value={useStore.getState().project.pose.orientation}
            onChange={(v) => edit((p) => void (p.pose.orientation = v))}
            options={[
              ['upright', 'Standing'],
              ['lying', 'Lying on its back'],
            ]}
          />
        </Row>
        <PoseYaw />
      </Section>
    </div>
  );
}

function PoseYaw() {
  const yaw = useStore((s) => s.project.pose.yaw);
  const edit = useEdit();
  return (
    <Row label="Turn">
      <Slider value={yaw} min={-180} max={180} step={1} unit="°" precision={0} onChange={(v) => edit((p) => void (p.pose.yaw = v), { key: 'yaw' })} />
    </Row>
  );
}

function LightEditor({ light, index }: { light: Light; index: number }) {
  const edit = useEdit();
  const set = (fn: (l: Light) => void, key: string) =>
    edit((p) => {
      const l = p.lights.find((x) => x.id === light.id);
      if (l) fn(l);
    }, { key: `light:${light.id}:${key}` });
  const [r, g, b] = kelvinToRgb(light.kelvin);
  return (
    <Section
      title={light.name}
      defaultOpen={index === 0}
      actions={
        <>
          <Toggle value={light.enabled} onChange={(v) => set((l) => (l.enabled = v), 'en')} />
          <button className="mini" title="Remove light" onClick={() => edit((p) => void (p.lights = p.lights.filter((x) => x.id !== light.id)))}>
            {Icons.trash}
          </button>
        </>
      }
    >
      <Row label="Name">
        <input className="text" value={light.name} onChange={(e) => set((l) => (l.name = e.target.value), 'name')} />
      </Row>
      <Row label="Direction" hint="Angle around the box; 0° is directly in front">
        <Slider value={light.azimuth} min={-180} max={180} step={1} unit="°" precision={0} onChange={(v) => set((l) => (l.azimuth = v), 'az')} />
      </Row>
      <Row label="Height" hint="Angle above the horizon">
        <Slider value={light.elevation} min={-10} max={90} step={1} unit="°" precision={0} onChange={(v) => set((l) => (l.elevation = v), 'el')} />
      </Row>
      <Row label="Distance">
        <Slider value={light.distance} min={0.3} max={4} step={0.05} unit="m" onChange={(v) => set((l) => (l.distance = v), 'dist')} />
      </Row>
      <div className="grid2">
        <Row label="Width">
          <NumberInput value={light.width} min={0.02} max={4} step={0.05} unit="m" onChange={(v) => set((l) => (l.width = v), 'w')} />
        </Row>
        <Row label="Height">
          <NumberInput value={light.height} min={0.02} max={4} step={0.05} unit="m" onChange={(v) => set((l) => (l.height = v), 'h')} />
        </Row>
      </div>
      <Row label="Intensity">
        <Slider value={light.intensity} min={0} max={40} step={0.1} precision={1} onChange={(v) => set((l) => (l.intensity = v), 'i')} />
      </Row>
      <Row label="Temperature">
        <span className="kelvin">
          <span className="swatch static" style={{ background: `rgb(${r * 255},${g * 255},${b * 255})` }} />
          <Slider value={light.kelvin} min={2000} max={10000} step={100} unit="K" precision={0} onChange={(v) => set((l) => (l.kelvin = v), 'k')} />
        </span>
      </Row>
    </Section>
  );
}

function LightDome() {
  const lights = useStore((s) => s.project.lights);
  const edit = useEdit();
  const ref = useRef<SVGSVGElement>(null);
  const R = 90;
  const toXY = (l: Light) => {
    const rr = R * (1 - l.elevation / 90);
    const a = (l.azimuth * Math.PI) / 180;
    return [R + 10 + rr * Math.sin(a), R + 10 + rr * Math.cos(a)];
  };
  const drag = (id: string) => (e: React.PointerEvent) => {
    const svg = ref.current!;
    (e.target as Element).setPointerCapture(e.pointerId);
    useStore.getState().checkpoint();
    const move = (ev: PointerEvent) => {
      const r = svg.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * (R * 2 + 20) - R - 10;
      const y = ((ev.clientY - r.top) / r.height) * (R * 2 + 20) - R - 10;
      const d = Math.min(R, Math.hypot(x, y));
      const az = Math.round((Math.atan2(x, y) * 180) / Math.PI);
      const el = Math.round(90 * (1 - d / R));
      edit((p) => {
        const l = p.lights.find((q) => q.id === id);
        if (l) {
          l.azimuth = az;
          l.elevation = el;
        }
      }, { history: false });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="dome">
      <svg ref={ref} viewBox={`0 0 ${R * 2 + 20} ${R * 2 + 20}`}>
        <circle cx={R + 10} cy={R + 10} r={R} className="ring" />
        <circle cx={R + 10} cy={R + 10} r={R * 0.667} className="ring faint" />
        <circle cx={R + 10} cy={R + 10} r={R * 0.333} className="ring faint" />
        <line x1={10} y1={R + 10} x2={R * 2 + 10} y2={R + 10} className="ring faint" />
        <line x1={R + 10} y1={10} x2={R + 10} y2={R * 2 + 10} className="ring faint" />
        <rect x={R + 10 - 9} y={R + 10 - 6} width={18} height={12} className="box-mark" />
        <text x={R + 10} y={R * 2 + 6} className="dome-label">
          Front
        </text>
        {lights.map((l) => {
          const [x, y] = toXY(l);
          const [r, g, b] = kelvinToRgb(l.kelvin);
          return (
            <g key={l.id} className={`dome-light ${l.enabled ? '' : 'off'}`} onPointerDown={drag(l.id)}>
              <circle cx={x} cy={y} r={7} fill={`rgb(${r * 255},${g * 255},${b * 255})`} />
              <text x={x} y={y - 11}>
                {l.name}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="hint">Seen from above with the front of the box at the bottom. Drag a light to move it; the centre is directly overhead.</p>
    </div>
  );
}

function LightingPanel() {
  const env = useStore((s) => s.project.environment);
  const lights = useStore((s) => s.project.lights);
  const assets = useStore((s) => s.assets);
  const addAsset = useStore((s) => s.addAsset);
  const edit = useEdit();
  const hdrInput = useRef<HTMLInputElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const [browseRes, setBrowseRes] = useState<PhResolution>(env.polyhaven.resolution);
  const [progress, setProgress] = useState<number | null>(null);
  const applyHdri = async (a: Pick<PhAsset, 'id' | 'name'>, res: PhResolution, onProgress: (f: number) => void) => {
    await hdriFile(a.id, res, onProgress);
    edit((p) => {
      p.environment.mode = 'polyhaven';
      p.environment.polyhaven = { id: a.id, name: a.name, resolution: res };
    });
  };
  const changeRes = async (res: PhResolution) => {
    if (progress !== null) return;
    setProgress(0);
    try {
      await applyHdri(env.polyhaven, res, setProgress);
    } catch (e) {
      window.alert(`The HDRI could not be downloaded. ${(e as Error).message ?? e}`);
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="panel">
      <Section title="Lighting preset">
        <div className="preset-grid">
          {Object.entries(LIGHTING_PRESETS).map(([k, p]) => (
            <button
              key={k}
              className="btn"
              // A preset sets the area lights only; the environment stays as chosen.
              onClick={() => edit((d) => void (d.lights = presetLights(k)))}
            >
              {p.name}
            </button>
          ))}
        </div>
        <p className="hint">Each preset replaces the area lights below. The environment is left as it is.</p>
      </Section>
      <Section title="Light positions">
        <LightDome />
      </Section>
      <Section
        title="Area lights"
        actions={
          <button
            className="mini"
            title="Add a light"
            onClick={() =>
              edit((p) =>
                void p.lights.push({
                  id: uid('light'),
                  name: `Light ${p.lights.length + 1}`,
                  enabled: true,
                  azimuth: 30,
                  elevation: 30,
                  distance: 1.2,
                  width: 0.6,
                  height: 0.6,
                  intensity: 5,
                  kelvin: 5600,
                }),
              )
            }
          >
            {Icons.plus}
          </button>
        }
      >
        {lights.map((l, i) => (
          <LightEditor key={l.id} light={l} index={i} />
        ))}
      </Section>
      <Section title="Environment">
        <Row label="Source">
          <Segmented
            value={env.mode}
            onChange={(v) => {
              edit((p) => void (p.environment.mode = v));
              if (v === 'polyhaven') setBrowsing(true);
            }}
            options={[
              ['polyhaven', 'Poly Haven'],
              ['studio', 'Gradient'],
              ['hdri', 'HDRI file'],
              ['none', 'None'],
            ]}
          />
        </Row>
        {env.mode === 'polyhaven' && (
          <>
            <Row label="HDRI">
              <span className="font-row">
                <span className="readonly ellipsis">{env.polyhaven.name}</span>
                <button className="btn small" onClick={() => setBrowsing(true)}>
                  Browse…
                </button>
              </span>
            </Row>
            <Row label="Resolution" hint="Higher resolutions give sharper reflections and backgrounds, but take longer to download">
              {progress === null ? (
                <Segmented value={env.polyhaven.resolution} onChange={changeRes} options={PH_RESOLUTIONS} />
              ) : (
                <span className="readonly">Downloading {Math.round(progress * 100)}%</span>
              )}
            </Row>
          </>
        )}
        {env.mode === 'hdri' && (
          <Row label="HDRI file">
            <span className="font-row">
              <span className="readonly ellipsis">{env.hdri && assets[env.hdri] ? assets[env.hdri].name : 'None loaded'}</span>
              <button className="btn small" onClick={() => hdrInput.current?.click()}>
                {Icons.upload} Load
              </button>
              <input
                ref={hdrInput}
                type="file"
                accept=".hdr,.exr"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const asset = { id: uid('hdri'), name: f.name, kind: 'hdri' as const, dataUrl: await readFileAsDataUrl(f) };
                  addAsset(asset);
                  edit((p) => void (p.environment.hdri = asset.id));
                  e.target.value = '';
                }}
              />
            </span>
          </Row>
        )}
        <Row label="Intensity">
          <Slider value={env.intensity} min={0} max={3} onChange={(v) => edit((p) => void (p.environment.intensity = v), { key: 'env-i' })} />
        </Row>
        <Row label="Rotation">
          <Slider value={env.rotation} min={-180} max={180} step={1} unit="°" precision={0} onChange={(v) => edit((p) => void (p.environment.rotation = v), { key: 'env-r' })} />
        </Row>
      </Section>
      {browsing && (
        <PolyHavenBrowser
          kind="hdris"
          current={env.mode === 'polyhaven' ? env.polyhaven.id : null}
          resolution={browseRes}
          onResolution={setBrowseRes}
          onPick={applyHdri}
          onClose={() => setBrowsing(false)}
        />
      )}
    </div>
  );
}

function ScenePanel() {
  const { backdrop, background, surface } = useStore((s) => s.project);
  const assets = useStore((s) => s.assets);
  const addAsset = useStore((s) => s.addAsset);
  const edit = useEdit();
  const photoInput = useRef<HTMLInputElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const [browseRes, setBrowseRes] = useState<PhResolution>(surface.texture.resolution);
  const [progress, setProgress] = useState<number | null>(null);
  const applyTexture = async (a: Pick<PhAsset, 'id' | 'name' | 'dimensions'>, res: PhResolution, onProgress: (f: number) => void) => {
    const bundled = BUNDLED_TEXTURES[a.id];
    let tint = bundled?.tint ?? surface.texture.tint;
    // The bundled woods are kept at 2K; other resolutions, and other textures, are downloaded.
    if (!(bundled && res === '2k')) tint = await textureTint((await textureFiles(a.id, res, onProgress)).diffuse);
    edit((p) => {
      p.surface.type = 'texture';
      p.surface.texture = { id: a.id, name: a.name, size: a.dimensions ?? bundled?.size ?? [1000, 1000], resolution: res, tint };
    });
  };
  const changeRes = async (res: PhResolution) => {
    if (progress !== null) return;
    setProgress(0);
    try {
      await applyTexture({ ...surface.texture, dimensions: surface.texture.size }, res, setProgress);
    } catch (e) {
      window.alert(`The texture could not be downloaded. ${(e as Error).message ?? e}`);
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="panel">
      <Section title="Stands on">
        <Row label="Surface">
          <Segmented
            value={surface.type}
            onChange={(v) => edit((p) => void (p.surface.type = v))}
            options={[
              ['none', 'None'],
              ['texture', 'Texture'],
            ]}
          />
        </Row>
        {surface.type === 'texture' && (
          <>
            <Row label="Texture">
              <span className="font-row">
                <span className="readonly ellipsis">{surface.texture.name}</span>
                <button className="btn small" onClick={() => setBrowsing(true)}>
                  Browse…
                </button>
              </span>
            </Row>
            <Row label="Resolution" hint="Higher resolutions keep the texture sharp close to the camera, but take longer to download">
              {progress === null ? (
                <Segmented value={surface.texture.resolution} onChange={changeRes} options={PH_RESOLUTIONS} />
              ) : (
                <span className="readonly">Downloading {Math.round(progress * 100)}%</span>
              )}
            </Row>
          </>
        )}
        <p className="hint">
          A tabletop placed under the box, in front of the backdrop. Textures are scanned from real surfaces and tile at their true size. Use Frame the box afterwards if the box moves out of shot.
        </p>
      </Section>
      {browsing && (
        <PolyHavenBrowser
          kind="textures"
          current={surface.type === 'texture' ? surface.texture.id : null}
          resolution={browseRes}
          onResolution={setBrowseRes}
          onPick={applyTexture}
          onClose={() => setBrowsing(false)}
        />
      )}
      <Section title="Backdrop">
        <Row label="Type">
          <Segmented
            value={backdrop.type}
            onChange={(v) => edit((p) => void (p.backdrop.type = v))}
            options={[
              ['sweep', 'Studio sweep'],
              ['floor', 'Floor'],
              ['none', 'None'],
            ]}
          />
        </Row>
        {backdrop.type !== 'none' && (
          <>
            <Row label="Colour">
              <ColorInput value={backdrop.color} onChange={(v) => edit((p) => void (p.backdrop.color = v), { key: 'bd-c' })} />
            </Row>
            <Row label="Roughness" hint="Low values give a reflective, glossy surface">
              <Slider value={backdrop.roughness} min={0.02} max={1} onChange={(v) => edit((p) => void (p.backdrop.roughness = v), { key: 'bd-r' })} />
            </Row>
          </>
        )}
        <Row label="Background">
          <Segmented
            value={background.mode}
            onChange={(v) => edit((p) => void (p.background.mode = v))}
            options={[
              ['color', 'Colour'],
              ['photo', 'Photo'],
              ['environment', 'Environment'],
              ['transparent', 'Transparent'],
            ]}
          />
        </Row>
        {background.mode === 'photo' && (
          <>
            <Row label="Photo">
              <span className="font-row">
                <span className="readonly ellipsis">{background.photo && assets[background.photo] ? assets[background.photo].name : 'None loaded'}</span>
                <button className="btn small" onClick={() => photoInput.current?.click()}>
                  {Icons.upload} Load
                </button>
                <input
                  ref={photoInput}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const asset = { id: uid('a'), name: f.name, kind: 'image' as const, dataUrl: await readFileAsDataUrl(f) };
                    addAsset(asset);
                    edit((p) => void (p.background.photo = asset.id));
                    e.target.value = '';
                  }}
                />
              </span>
            </Row>
            <Row label="Background blur" hint="How far out of focus the photo is, like opening up the lens aperture">
              <Slider value={background.blur * 100} min={0} max={5} step={0.05} unit="%" onChange={(v) => edit((p) => void (p.background.blur = v / 100), { key: 'bg-blur' })} />
            </Row>
            <Row label="Bokeh highlights" hint="How strongly bright points in the photo bloom into discs">
              <Slider value={background.bokeh} min={0} max={1} onChange={(v) => edit((p) => void (p.background.bokeh = v), { key: 'bg-bokeh' })} />
            </Row>
            <Row label="Aperture shape">
              <Select
                value={String(background.blades)}
                onChange={(v) => edit((p) => void (p.background.blades = Number(v)))}
                options={[
                  ['0', 'Round'],
                  ['5', 'Five blades'],
                  ['6', 'Six blades'],
                  ['8', 'Eight blades'],
                ]}
              />
            </Row>
            <p className="hint">
              The photo fills the output frame behind the box. Set Backdrop to None to reveal it, and stand the box on a textured surface so it has something to cast its shadow on. Depth of field on the box itself is set under Camera.
            </p>
          </>
        )}
        {background.mode === 'environment' && (
          <Row label="Background blur" hint="Softens the environment behind the box, as if it were out of focus; the lighting is unaffected">
            <Slider value={background.envBlur * 100} min={0} max={100} step={1} unit="%" precision={0} onChange={(v) => edit((p) => void (p.background.envBlur = v / 100), { key: 'bg-env-blur' })} />
          </Row>
        )}
        {background.mode === 'color' && (
          <Row label="Colour">
            <ColorInput value={background.color} onChange={(v) => edit((p) => void (p.background.color = v), { key: 'bg-c' })} />
          </Row>
        )}
        {background.mode === 'color' && (
          <div className="button-row">
            {(
              [
                ['White', '#ffffff', '#f2f2f0', 0.8],
                ['Grey', '#d9d6d0', '#d9d6d0', 0.75],
                ['Black', '#000000', '#0b0b0c', 0.55],
              ] as [string, string, string, number][]
            ).map(([name, bg, bd, rough]) => (
              <button
                key={name}
                className="btn"
                title={`${name} background and backdrop`}
                onClick={() =>
                  edit((p) => {
                    p.background.mode = 'color';
                    p.background.color = bg;
                    p.backdrop.color = bd;
                    p.backdrop.roughness = rough;
                  })
                }
              >
                <span className="swatch static" style={{ background: bg }} />
                {name}
              </button>
            ))}
            <button className="btn" onClick={() => edit((p) => void (p.background.color = p.backdrop.color))}>
              Match background to backdrop
            </button>
          </div>
        )}
      </Section>
    </div>
  );
}

const CAMERA_PRESETS: { name: string; az: number; el: number }[] = [
  { name: 'Three-quarter', az: 35, el: 18 },
  { name: 'Front', az: 0, el: 6 },
  { name: 'Low hero', az: 28, el: 2 },
  { name: 'High angle', az: 30, el: 42 },
  { name: 'Side', az: 90, el: 8 },
  { name: 'Top down', az: 0, el: 89 },
];

interface Orbit {
  az: number; // deg around the target, 0 = in front
  el: number; // deg above the horizon
  dist: number; // m
}

function cameraOrbit(c: CameraSpec): Orbit {
  const [dx, dy, dz] = c.position.map((v, i) => v - c.target[i]);
  const dist = Math.hypot(dx, dy, dz) || 1;
  return {
    az: (Math.atan2(dx, dz) * 180) / Math.PI,
    el: (Math.asin(Math.max(-1, Math.min(1, dy / dist))) * 180) / Math.PI,
    dist,
  };
}

type Vec3 = [number, number, number];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The camera's right, up and forward directions, as used when panning in the 3D view. */
function cameraAxes(c: CameraSpec): [Vec3, Vec3, Vec3] {
  const fwd = unit(sub(c.target, c.position));
  let right = cross(fwd, [0, 1, 0]);
  if (Math.hypot(...right) < 1e-6) right = [1, 0, 0];
  right = unit(right);
  return [right, cross(right, fwd), fwd];
}

/**
 * Where the box sits in the frame, in mm across and up the picture. Panning moves the camera's
 * target away from the box centre, so the box moves the opposite way in the frame.
 */
function boxInFrame(c: CameraSpec, centre: Vec3): { x: number; y: number } {
  const [right, up] = cameraAxes(c);
  const d = sub(c.target, centre);
  return { x: -dot(d, right) * 1000, y: -dot(d, up) * 1000 };
}

function CameraPanel() {
  const cam = useStore((s) => s.project.camera);
  const look = useStore((s) => s.project.look);
  const edit = useEdit();
  const set = (fn: (c: CameraSpec) => void, key: string) =>
    edit(
      (p) => {
        fn(p.camera);
      },
      { key: `cam:${key}` },
    );

  const applyPreset = (az: number, el: number) => {
    const p = useStore.getState().project;
    const target: [number, number, number] = [0, boxCentreHeight(p), 0];
    const a = (az * Math.PI) / 180;
    const e = (el * Math.PI) / 180;
    const pos: [number, number, number] = [Math.cos(e) * Math.sin(a), target[1] + Math.sin(e), Math.cos(e) * Math.cos(a)];
    const spec = { ...p.camera, position: pos, target };
    const framed = viewport ? viewport.frameBox({ ...p, camera: spec }) : spec;
    edit((d) => void (d.camera = framed));
  };

  const orbit = cameraOrbit(cam);
  // Moves the camera around its target, keeping the other two of angle, height and distance.
  const setOrbit = (o: Partial<Orbit>, key: string) =>
    set((c) => {
      const { az, el, dist } = { ...cameraOrbit(c), ...o };
      const a = (az * Math.PI) / 180;
      const e = (el * Math.PI) / 180;
      const [tx, ty, tz] = c.target;
      c.position = [tx + dist * Math.cos(e) * Math.sin(a), ty + dist * Math.sin(e), tz + dist * Math.cos(e) * Math.cos(a)];
    }, `orbit:${key}`);

  const centreHeight = useStore((s) => boxCentreHeight(s.project));
  const centre: Vec3 = [0, centreHeight, 0];
  const framing = boxInFrame(cam, centre);
  // Pans the camera and its target together, as a two-finger drag in the 3D view does.
  const setFraming = (axis: 'x' | 'y', mm: number) =>
    set((c) => {
      const axes = cameraAxes(c);
      const now = boxInFrame(c, centre);
      const delta = (now[axis] - mm) / 1000;
      const dir = axis === 'x' ? axes[0] : axes[1];
      c.target = [c.target[0] + dir[0] * delta, c.target[1] + dir[1] * delta, c.target[2] + dir[2] * delta];
      c.position = [c.position[0] + dir[0] * delta, c.position[1] + dir[1] * delta, c.position[2] + dir[2] * delta];
    }, `pan:${axis}`);

  return (
    <div className="panel">
      <FrameSection />
      <Section title="Viewpoint">
        <div className="preset-grid">
          {CAMERA_PRESETS.map((c) => (
            <button key={c.name} className="btn" onClick={() => applyPreset(c.az, c.el)}>
              {c.name}
            </button>
          ))}
        </div>
        <p className="hint">Drag in the 3D view to orbit, right-drag to pan and scroll to move closer.</p>
        <Row label="Angle" hint="Angle around the box; 0° is directly in front">
          <Slider value={orbit.az} min={-180} max={180} step={1} unit="°" precision={0} onChange={(v) => setOrbit({ az: v }, 'az')} />
        </Row>
        <Row label="Height" hint="Angle above the horizon">
          <Slider value={orbit.el} min={-89} max={89} step={1} unit="°" precision={0} onChange={(v) => setOrbit({ el: v }, 'el')} />
        </Row>
        <Row label="Distance" hint="Distance from the camera to the point it looks at">
          <Slider value={orbit.dist} min={0.08} max={6} step={0.01} unit="m" onChange={(v) => setOrbit({ dist: v }, 'dist')} />
        </Row>
        <Row label="Horizontal position" hint="Moves the box left or right in the frame">
          <Slider value={framing.x} min={-200} max={200} step={1} unit="mm" precision={0} onChange={(v) => setFraming('x', v)} />
        </Row>
        <Row label="Vertical position" hint="Moves the box up or down in the frame">
          <Slider value={framing.y} min={-200} max={200} step={1} unit="mm" precision={0} onChange={(v) => setFraming('y', v)} />
        </Row>
      </Section>
      <Section title="Lens">
        <Row label="Focal length" hint="Full-frame equivalent">
          <Slider value={cam.focal} min={18} max={200} step={1} unit="mm" precision={0} onChange={(v) => set((c) => (c.focal = v), 'focal')} />
        </Row>
        <Row label="Depth of field">
          <Toggle value={cam.fStop > 0} onChange={(v) => set((c) => (c.fStop = v ? 4 : 0), 'dof')} />
        </Row>
        {cam.fStop > 0 && (
          <>
            <Row label="Aperture" hint="Smaller f-numbers give a shallower depth of field; focus is on the box centre">
              <Slider value={cam.fStop} min={1.2} max={22} step={0.1} unit="f/" precision={1} onChange={(v) => set((c) => (c.fStop = v), 'f')} />
            </Row>
            <Row label="Blades" hint="Number of aperture blades; 0 gives round highlights">
              <NumberInput value={cam.blades} min={0} max={12} step={1} precision={0} onChange={(v) => set((c) => (c.blades = v), 'blades')} />
            </Row>
          </>
        )}
      </Section>
      <Section title="Exposure">
        <Row label="Exposure">
          <Slider value={look.exposure} min={-4} max={4} step={0.05} unit="EV" onChange={(v) => edit((p) => void (p.look.exposure = v), { key: 'exp' })} />
        </Row>
        <Row label="Vignette" hint="Darkens the corners of the image, as a camera lens does">
          <Slider value={look.vignette} min={0} max={1} onChange={(v) => edit((p) => void (p.look.vignette = v), { key: 'vig' })} />
        </Row>
        <Row label="Tone mapping">
          <Select
            value={look.toneMapping}
            onChange={(v) => edit((p) => void (p.look.toneMapping = v))}
            options={[
              ['aces', 'ACES filmic (contrasty)'],
              ['agx', 'AgX (filmic, soft)'],
              ['neutral', 'Khronos neutral (true colour)'],
            ]}
          />
        </Row>
      </Section>
      <WhiteBalanceSection />
    </div>
  );
}

/**
 * Camera white balance. Temperature is the colour of light that appears white: lower settings
 * cool the image and higher ones warm it. The dropper sets both from a point in the 3D view that
 * should be neutral.
 */
function WhiteBalanceSection() {
  const look = useStore((s) => s.project.look);
  const dropper = useStore((s) => s.ui.dropper);
  const setUi = useStore((s) => s.setUi);
  const edit = useEdit();
  return (
    <Section
      title="White balance"
      actions={
        <button className={`mini ${dropper ? 'active' : ''}`} title="Pick a neutral point in the 3D view" aria-pressed={dropper} onClick={() => setUi({ dropper: !dropper })}>
          {Icons.dropper}
        </button>
      }
    >
      <Row label="Temperature" hint="The colour of light that appears white. Lower values cool the image; higher values warm it">
        <Slider value={look.whiteBalance} min={2000} max={12000} step={50} unit="K" precision={0} onChange={(v) => edit((p) => void (p.look.whiteBalance = v), { key: 'wb' })} />
      </Row>
      <Row label="Tint" hint="Negative values add green; positive values add magenta">
        <Slider value={look.tint} min={-100} max={100} step={1} precision={0} onChange={(v) => edit((p) => void (p.look.tint = v), { key: 'tint' })} />
      </Row>
      <div className="button-row">
        <button className={`btn ${dropper ? 'primary' : ''}`} onClick={() => setUi({ dropper: !dropper })}>
          {Icons.dropper} {dropper ? 'Click a neutral point…' : 'Pick neutral point'}
        </button>
        <button
          className="btn"
          disabled={look.whiteBalance === 6500 && look.tint === 0}
          onClick={() =>
            edit((p) => {
              p.look.whiteBalance = 6500;
              p.look.tint = 0;
            })
          }
        >
          Reset
        </button>
      </div>
      <p className="hint">Choose the dropper, then click something in the 3D view that should be white or grey, such as the backdrop or an unprinted part of the box.</p>
    </Section>
  );
}

const ASPECTS: [string, string, number][] = [
  ['1:1', 'Square (1:1)', 1],
  ['4:5', 'Portrait (4:5)', 4 / 5],
  ['2:3', 'Portrait (2:3)', 2 / 3],
  ['9:16', 'Tall (9:16)', 9 / 16],
  ['5:4', 'Landscape (5:4)', 5 / 4],
  ['3:2', 'Landscape (3:2)', 3 / 2],
  ['16:9', 'Widescreen (16:9)', 16 / 9],
];

/**
 * The shape and size of the output image. It is the same setting as the size in the Render dialog;
 * the frame in the 3D view follows it. Changing the aspect ratio keeps the longer side.
 */
function FrameSection() {
  const render = useStore((s) => s.project.render);
  const edit = useEdit();
  const ratio = render.width / render.height;
  const aspect = ASPECTS.find(([, , r]) => Math.abs(r - ratio) < 0.005)?.[0] ?? 'custom';
  const setAspect = (k: string) => {
    const a = ASPECTS.find((x) => x[0] === k);
    if (!a) return;
    const long = Math.max(render.width, render.height);
    const [w, h] = a[2] >= 1 ? [long, long / a[2]] : [long * a[2], long];
    edit((p) => void (p.render = { ...p.render, width: Math.round(w), height: Math.round(h) }));
  };
  return (
    <Section title="Frame">
      <Row label="Aspect ratio">
        <Select value={aspect} onChange={setAspect} options={[...ASPECTS.map(([k, l]) => [k, l] as [string, string]), ['custom', 'Custom']]} />
      </Row>
      <div className="grid2">
        <Row label="Width">
          <NumberInput value={render.width} min={64} max={8192} step={10} precision={0} unit="px" onChange={(v) => edit((p) => void (p.render.width = Math.round(v)))} />
        </Row>
        <Row label="Height">
          <NumberInput value={render.height} min={64} max={8192} step={10} precision={0} unit="px" onChange={(v) => edit((p) => void (p.render.height = Math.round(v)))} />
        </Row>
      </div>
      <p className="hint">The size of the rendered image, as also set in the Render dialog. The corner marks in the 3D view show the frame.</p>
    </Section>
  );
}

/**
 * A Poly Haven texture covering the whole box, as one sheet across the net, in place of the face
 * colours. The layers print on top of it.
 */
function BoxTextureSection() {
  const tex = useStore((s) => s.project.boxTexture);
  const edit = useEdit();
  const [browsing, setBrowsing] = useState(false);
  const [browseRes, setBrowseRes] = useState<PhResolution>(tex?.resolution ?? '2k');
  const [progress, setProgress] = useState<number | null>(null);
  const set = (fn: (t: NonNullable<Project['boxTexture']>) => void, key: string) => edit((p) => void (p.boxTexture && fn(p.boxTexture)), { key: `boxtex:${key}` });

  const apply = async (a: Pick<PhAsset, 'id' | 'name' | 'dimensions'>, res: PhResolution, onProgress: (f: number) => void) => {
    await textureFiles(a.id, res, onProgress);
    edit((p) => {
      const old = p.boxTexture;
      p.boxTexture = {
        id: a.id,
        name: a.name,
        size: a.dimensions ?? [1000, 1000],
        resolution: res,
        // A different texture keeps the size, position and rotation already set.
        scale: old?.scale ?? 1,
        offsetX: old?.offsetX ?? 0,
        offsetY: old?.offsetY ?? 0,
        rotation: old?.rotation ?? 0,
      };
    });
  };
  const changeRes = async (res: PhResolution) => {
    if (!tex || progress !== null) return;
    setProgress(0);
    try {
      await apply({ ...tex, dimensions: tex.size }, res, setProgress);
    } catch (e) {
      window.alert(`The texture could not be downloaded. ${(e as Error).message ?? e}`);
    } finally {
      setProgress(null);
    }
  };

  return (
    <Section title="Texture">
      <Row label="Texture">
        <span className="font-row">
          <span className="readonly ellipsis">{tex ? tex.name : 'None'}</span>
          <button className="btn small" onClick={() => setBrowsing(true)}>
            Browse…
          </button>
          {tex && (
            <button className="btn small" title="Remove the texture and show the face colours again" onClick={() => edit((p) => void (p.boxTexture = null))}>
              Remove
            </button>
          )}
        </span>
      </Row>
      {tex && (
        <>
          <Row label="Size" hint="100 % shows the texture at the real size of the scanned surface">
            <Slider value={tex.scale * 100} min={5} max={500} step={1} unit="%" precision={0} onChange={(v) => set((t) => (t.scale = v / 100), 'scale')} />
          </Row>
          <div className="grid2">
            <Row label="X" hint="Moves the texture left or right">
              <NumberInput value={tex.offsetX} unit="mm" step={1} precision={1} onChange={(v) => set((t) => (t.offsetX = v), 'x')} />
            </Row>
            <Row label="Y" hint="Moves the texture up or down">
              <NumberInput value={tex.offsetY} unit="mm" step={1} precision={1} onChange={(v) => set((t) => (t.offsetY = v), 'y')} />
            </Row>
          </div>
          <Row label="Rotation">
            <Slider value={tex.rotation} min={-180} max={180} step={1} unit="°" precision={0} onChange={(v) => set((t) => (t.rotation = v), 'rot')} />
          </Row>
          <Row label="Resolution" hint="Higher resolutions keep the texture sharp close up, but take longer to download">
            {progress === null ? (
              <Segmented value={tex.resolution} onChange={changeRes} options={PH_RESOLUTIONS} />
            ) : (
              <span className="readonly">Downloading {Math.round(progress * 100)}%</span>
            )}
          </Row>
          <p className="hint">
            The texture covers every face, in place of the face colours, and the layers print on top of it. It runs on across the folds that are joined in the net. Its own surface
            roughness shows when the finish is Uncoated.
          </p>
        </>
      )}
      {browsing && (
        <PolyHavenBrowser kind="textures" current={tex?.id ?? null} resolution={browseRes} onResolution={setBrowseRes} onPick={apply} onClose={() => setBrowsing(false)} />
      )}
    </Section>
  );
}
