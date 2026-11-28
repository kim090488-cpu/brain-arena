"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";

type Props = {
  heightmap: number[][];
  /** undefined면 전체 표시. 숫자면 그 층 이하만 보임(= 위층은 투명). */
  revealMaxLevel?: number;
  /** 기둥 위에 층수 Sprite 표시 여부. */
  showLabels?: boolean;
};

type SceneCtx = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  state: {
    yaw: number;
    pitch: number;
    distance: number;
    pivot: THREE.Vector3;
    autoRotate: boolean;
    dragging: boolean;
    lastX: number;
    lastY: number;
  };
};

export function CubeScene({ heightmap, revealMaxLevel, showLabels }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<SceneCtx | null>(null);

  // 초기화 (1회)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0a14);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = "none";
    renderer.domElement.style.cursor = "grab";

    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    scene.add(new THREE.AmbientLight(0x6b7280, 0.55));
    const dir = new THREE.DirectionalLight(0xfff5e0, 1.5);
    dir.position.set(10, 20, 10);
    scene.add(dir);
    const rim = new THREE.DirectionalLight(0x4f46e5, 0.6);
    rim.position.set(-10, 8, -10);
    scene.add(rim);

    const state = {
      yaw: Math.PI / 4,
      pitch: Math.PI / 6,
      distance: 12,
      pivot: new THREE.Vector3(0, 0, 0),
      autoRotate: true,
      dragging: false,
      lastX: 0,
      lastY: 0,
    };

    const updateCamera = () => {
      const { yaw, pitch, distance, pivot } = state;
      camera.position.x = pivot.x + distance * Math.cos(pitch) * Math.sin(yaw);
      camera.position.y = pivot.y + distance * Math.sin(pitch);
      camera.position.z = pivot.z + distance * Math.cos(pitch) * Math.cos(yaw);
      camera.lookAt(pivot);
    };

    const onDown = (e: PointerEvent) => {
      state.dragging = true;
      state.autoRotate = false;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      renderer.domElement.setPointerCapture(e.pointerId);
      renderer.domElement.style.cursor = "grabbing";
    };
    const onMove = (e: PointerEvent) => {
      if (!state.dragging) return;
      const dx = e.clientX - state.lastX;
      const dy = e.clientY - state.lastY;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      state.yaw -= dx * 0.008;
      state.pitch = Math.max(
        -Math.PI / 2 + 0.15,
        Math.min(Math.PI / 2 - 0.15, state.pitch + dy * 0.006),
      );
    };
    const onUp = (e: PointerEvent) => {
      state.dragging = false;
      try {
        renderer.domElement.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      renderer.domElement.style.cursor = "grab";
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      state.distance = Math.max(4, Math.min(40, state.distance + e.deltaY * 0.01));
    };

    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointercancel", onUp);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

    let frameId = 0;
    const render = () => {
      if (state.autoRotate && !state.dragging) {
        state.yaw += 0.0035;
      }
      updateCamera();
      renderer.render(scene, camera);
      frameId = requestAnimationFrame(render);
    };
    render();

    ctxRef.current = { scene, camera, renderer, state };

    return () => {
      cancelAnimationFrame(frameId);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointercancel", onUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      renderer.dispose();
      ctxRef.current = null;
    };
  }, []);

  // heightmap 변경 시 큐브 재생성
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const { scene, state } = ctx;

    const prev = scene.getObjectByName("cubes");
    if (prev) {
      scene.remove(prev);
      disposeObject(prev);
    }

    if (heightmap.length === 0) return;
    const group = buildCubeGroup(heightmap);
    scene.add(group);

    const size = heightmap.length;
    let maxHeight = 0;
    for (const row of heightmap) for (const h of row) if (h > maxHeight) maxHeight = h;

    state.pivot.set(0, maxHeight / 2, 0);
    state.distance = Math.max(8, size * 2.5);
    // 새 맵이 등장하면 자동 회전 재개
    state.autoRotate = true;
  }, [heightmap]);

  // revealMaxLevel 변경 → 위층 투명화
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const group = ctx.scene.getObjectByName("cubes");
    if (!group) return;
    for (const child of group.children) {
      const level = child.userData.level as number | undefined;
      if (level === undefined) continue;
      const target =
        revealMaxLevel === undefined || level <= revealMaxLevel ? 1 : 0;
      const mat = (child as THREE.InstancedMesh).material as THREE.MeshStandardMaterial;
      mat.opacity = target;
      child.visible = target > 0;
    }
    // edges도 함께 (전체 하나라 toggle만)
    const edges = group.getObjectByName("edges");
    if (edges) edges.visible = revealMaxLevel === undefined || revealMaxLevel >= 0;
  }, [revealMaxLevel]);

  // showLabels 변경 → Sprite 그룹 재생성
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const { scene } = ctx;
    const prev = scene.getObjectByName("labels");
    if (prev) {
      scene.remove(prev);
      disposeObject(prev);
    }
    if (!showLabels || heightmap.length === 0) return;
    const group = buildLabelGroup(heightmap);
    scene.add(group);
  }, [showLabels, heightmap]);

  return <div ref={containerRef} className="h-full w-full overflow-hidden rounded-xl" />;
}

function buildCubeGroup(heightmap: number[][]): THREE.Group {
  const group = new THREE.Group();
  group.name = "cubes";
  const size = heightmap.length;
  let maxHeight = 0;
  for (const row of heightmap) for (const h of row) if (h > maxHeight) maxHeight = h;

  // 층별 인스턴스 수 집계
  const countsByLevel = new Array(maxHeight).fill(0);
  for (const row of heightmap) {
    for (const h of row) {
      for (let y = 0; y < h; y++) countsByLevel[y] += 1;
    }
  }

  // 공유 BoxGeometry
  const boxGeo = new THREE.BoxGeometry(0.95, 0.95, 0.95);

  const meshes: THREE.InstancedMesh[] = [];
  for (let y = 0; y < maxHeight; y++) {
    if (countsByLevel[y] === 0) continue;
    const brightness = 0.75 + (y / Math.max(1, maxHeight - 1)) * 0.25;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setHSL(0, 0, brightness),
      roughness: 0.5,
      metalness: 0.08,
      transparent: true,
      opacity: 1,
    });
    const im = new THREE.InstancedMesh(boxGeo, mat, countsByLevel[y]);
    im.name = `level-${y}`;
    im.userData.level = y;
    meshes.push(im);
    group.add(im);
  }

  const indices = new Array(maxHeight).fill(0);
  const dummy = new THREE.Object3D();
  const c = (size - 1) / 2;

  const edgeTemplate = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.95, 0.95, 0.95));
  const epos = Array.from(edgeTemplate.attributes.position.array as Float32Array);
  edgeTemplate.dispose();
  const edgePositions: number[] = [];

  let totalInstances = 0;
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const h = heightmap[x][z];
      for (let y = 0; y < h; y++) {
        const wx = x - c;
        const wz = z - c;
        dummy.position.set(wx, y + 0.5, wz);
        dummy.updateMatrix();
        const im = meshes[y];
        if (!im) continue;
        im.setMatrixAt(indices[y]++, dummy.matrix);
        totalInstances += 1;
        for (let i = 0; i < epos.length; i += 3) {
          edgePositions.push(epos[i] + wx, epos[i + 1] + (y + 0.5), epos[i + 2] + wz);
        }
      }
    }
  }
  for (const im of meshes) im.instanceMatrix.needsUpdate = true;

  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute("position", new THREE.Float32BufferAttribute(edgePositions, 3));
  const edges = new THREE.LineSegments(
    edgeGeo,
    new THREE.LineBasicMaterial({ color: 0x0a0a14, transparent: true, opacity: 0.9 }),
  );
  edges.name = "edges";
  group.add(edges);

  // 바닥 그리드
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(size + 4, size + 4),
    new THREE.MeshStandardMaterial({ color: 0x1a1a24, roughness: 0.9 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.01;
  ground.name = "ground";
  group.add(ground);

  group.userData.totalInstances = totalInstances;
  return group;
}

function buildLabelGroup(heightmap: number[][]): THREE.Group {
  const group = new THREE.Group();
  group.name = "labels";
  const size = heightmap.length;
  const c = (size - 1) / 2;
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const h = heightmap[x][z];
      if (h === 0) continue;
      const sprite = makeTextSprite(String(h));
      sprite.position.set(x - c, h + 0.45, z - c);
      group.add(sprite);
    }
  }
  return group;
}

function makeTextSprite(text: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = "rgba(10, 10, 20, 0.8)";
    const r = 20;
    roundRect(ctx, 20, 30, 88, 68, r);
    ctx.fill();
    ctx.fillStyle = "#fde047";
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 4;
    ctx.font = "bold 56px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeText(text, 64, 66);
    ctx.fillText(text, 64, 66);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.9, 0.9, 1);
  return sprite;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose?.();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose?.());
    else mat?.dispose?.();
  });
}
