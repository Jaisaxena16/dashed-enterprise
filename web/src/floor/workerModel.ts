// The worker figure shared by the floor (Figures.tsx) and the agent portraits (web/src/portraits): Quaternius's
// CC0 mannequin (web/public/models/worker.glb) merged into one skinned draw with a tone per vertex, and the
// lacquer material (a clearcoat in the agent's colour, a pearl head and hands, deeper joints, a fresnel sheen).
// Pure three.js, no React, so the portrait studio can load it without the floor.
import { type AnimationClip, BufferAttribute, BufferGeometry, Color, DoubleSide, MeshPhysicalMaterial, SkinnedMesh, Vector3, type Material, type Object3D } from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { MODEL, type ClipName } from './figureAnim.ts';
import { SIT_ENTER_S, SIT_EXIT_S } from './steering.ts';

/** Where the one-shot sitting clips really end (see SIT_ENTER_S). */
const CLIP_END: Partial<Record<ClipName, number>> = { Sitting_Enter: SIT_ENTER_S, Sitting_Exit: SIT_EXIT_S };

/** The model URL. */
export const MODEL_URL = `${import.meta.env.BASE_URL ?? '/'}${MODEL.url}?v=${MODEL.version}`;

/** Head and hands: a soft pearl. Joints: the body colour deepened toward graphite. Sheen: the fresnel at rest. */
export const WORKER_LOOK = {
  pearl: '#F3F2EF',
  jointMix: 0.5,
  joint: '#2B2C30',
  sheen: 0.03, /* matte studio finish (2026-11-23): no glassy edge */
} as const;

const _p1 = new Vector3();
const _col = new Color();

export interface Prototype {
  scene: Object3D;
  clips: Map<ClipName, AnimationClip>;
  geometry: BufferGeometry;
}

const prototypes = new WeakMap<object, Prototype>();

export const PEARL_BONES = /^(Head|hand_[lr]|(thumb|index|middle|ring|pinky)_0\d(_leaf)?_[lr])$/;

/**
 * One skinned geometry from the model's two primitives (the shell and the joint rings), with a tone per vertex:
 * 0 body, 1 pearl (head and hands, blended by skin weight so the neck and wrists fade softly), 2 joint.
 */
function mergeWorker(main: SkinnedMesh, joints: SkinnedMesh | undefined): BufferGeometry {
  const parts = joints ? [main, joints] : [main];
  const bones = main.skeleton.bones;
  let count = 0;
  let indices = 0;
  for (const p of parts) {
    count += p.geometry.attributes.position.count;
    indices += p.geometry.index ? p.geometry.index.count : p.geometry.attributes.position.count;
  }
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  const si = new Uint16Array(count * 4);
  const sw = new Float32Array(count * 4);
  const tone = new Float32Array(count);
  const index = new Uint32Array(indices);
  const pearl = bones.map((b) => PEARL_BONES.test(b.name));
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    const g = p.geometry;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const I = g.attributes.skinIndex;
    const W = g.attributes.skinWeight;
    const isJoint = p === joints;
    for (let i = 0; i < P.count; i++) {
      const k = vo + i;
      pos[k * 3] = P.getX(i);
      pos[k * 3 + 1] = P.getY(i);
      pos[k * 3 + 2] = P.getZ(i);
      _p1.set(N.getX(i), N.getY(i), N.getZ(i)).normalize();
      nor[k * 3] = _p1.x;
      nor[k * 3 + 1] = _p1.y;
      nor[k * 3 + 2] = _p1.z;
      let wsum = 0;
      let tsum = 0;
      for (let c = 0; c < 4; c++) {
        const bi = I.getComponent(i, c);
        const wi = W.getComponent(i, c);
        si[k * 4 + c] = bi;
        sw[k * 4 + c] = wi;
        wsum += wi;
        if (pearl[bi]) tsum += wi;
      }
      tone[k] = isJoint ? 2 : wsum > 0 ? Math.min(1, (tsum / wsum) * 1.15) : 0;
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    else for (let i = 0; i < P.count; i++) index[io++] = vo + i;
    vo += P.count;
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nor, 3));
  out.setAttribute('skinIndex', new BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new BufferAttribute(sw, 4));
  out.setAttribute('aTone', new BufferAttribute(tone, 1));
  out.setIndex(new BufferAttribute(index, 1));
  out.computeBoundingSphere();
  return out;
}

export function prototypeOf(gltf: { scene: Object3D; animations: AnimationClip[] }): Prototype {
  const hit = prototypes.get(gltf);
  if (hit) return hit;
  const scene = cloneSkinned(gltf.scene);
  const skinned: SkinnedMesh[] = [];
  scene.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) skinned.push(o as SkinnedMesh);
  });
  if (skinned.length === 0) throw new Error('The worker model has no skinned mesh.');
  const byMat = (name: string) => skinned.find((s) => (s.material as Material).name === name);
  const main = byMat('M_Main') ?? skinned[0];
  const joints = byMat('M_Joints') ?? skinned.find((s) => s !== main);
  const geometry = mergeWorker(main, joints);
  main.geometry = geometry;
  for (const s of skinned) if (s !== main) s.removeFromParent();
  const clips = new Map<ClipName, AnimationClip>();
  for (const c of gltf.animations) {
    const clip = c.clone();
    // Cut the loop-closing last key off the one-shot sitting clips: otherwise they snap back to their first pose
    // at the very end (half standing in the chair, or back in the chair after standing up).
    const end = CLIP_END[clip.name as ClipName];
    if (end !== undefined && clip.duration > end) {
      clip.duration = end;
      clip.trim();
    }
    clips.set(clip.name as ClipName, clip);
  }
  const proto = { scene, clips, geometry };
  prototypes.set(gltf, proto);
  return proto;
}

export interface WorkerUniforms {
  uBody: { value: Color };
  uPearl: { value: Color };
  uJoint: { value: Color };
  uRim: { value: number };
  uRimColor: { value: Color };
}

/** A matte, soft-satin studio finish (owner, 2026-11-23: no glass shine): no clearcoat, low specular, a faint edge. */
export function workerMaterial(): { mat: MeshPhysicalMaterial; u: WorkerUniforms } {
  const u: WorkerUniforms = {
    uBody: { value: new Color('#2F6BFF') },
    uPearl: { value: new Color(WORKER_LOOK.pearl) },
    uJoint: { value: new Color(WORKER_LOOK.joint) },
    uRim: { value: WORKER_LOOK.sheen },
    uRimColor: { value: new Color('#ffffff') },
  };
  const mat = new MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.82, metalness: 0, clearcoat: 0, specularIntensity: 0.25, side: DoubleSide });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTone;\nvarying float vTone;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTone = aTone;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying float vTone;\nuniform vec3 uBody;\nuniform vec3 uPearl;\nuniform vec3 uJoint;\nuniform float uRim;\nuniform vec3 uRimColor;',
      )
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec3 toneColor = mix( uBody, uPearl, clamp( vTone, 0.0, 1.0 ) );\ntoneColor = mix( toneColor, uJoint, step( 1.5, vTone ) );\nvec4 diffuseColor = vec4( toneColor, opacity );',
      )
      .replace(
        '#include <opaque_fragment>',
        'float rimF = pow( 1.0 - clamp( abs( dot( normalize( normal ), normalize( vViewPosition ) ) ), 0.0, 1.0 ), 3.0 );\noutgoingLight = mix( outgoingLight, uRimColor, rimF * uRim );\n#include <opaque_fragment>',
      );
  };
  mat.customProgramCacheKey = () => 'dashed-worker-matte-v2';
  return { mat, u };
}

export interface Bones {
  pelvis?: Object3D;
  head?: Object3D;
  neck?: Object3D;
  upperL?: Object3D;
  lowerL?: Object3D;
  handL?: Object3D;
  upperR?: Object3D;
  lowerR?: Object3D;
  handR?: Object3D;
}

export function findBones(root: Object3D): Bones {
  const b: Bones = {};
  root.traverse((o) => {
    switch (o.name) {
      case 'Head':
        b.head = o;
        break;
      case 'pelvis':
        b.pelvis = o;
        break;
      case 'neck_01':
        b.neck = o;
        break;
      case 'upperarm_l':
        b.upperL = o;
        break;
      case 'lowerarm_l':
        b.lowerL = o;
        break;
      case 'hand_l':
        b.handL = o;
        break;
      case 'upperarm_r':
        b.upperR = o;
        break;
      case 'lowerarm_r':
        b.lowerR = o;
        break;
      case 'hand_r':
        b.handR = o;
        break;
      default:
        break;
    }
  });
  return b;
}

/** Paints the lacquer in an agent's colour (not pushed to full brightness: a near-black agent stays graphite). */
export function paintWorker(u: WorkerUniforms, color: string): void {
  u.uBody.value.set(color);
  u.uJoint.value.copy(u.uBody.value).lerp(_col.set(WORKER_LOOK.joint), WORKER_LOOK.jointMix);
}
