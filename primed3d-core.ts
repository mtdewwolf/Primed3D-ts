type FaceAdjacency = Map<number, Set<number>>;
type FaceVisitor = (faceIndex: number) => void;

interface TraversalScratch {
  visited: Uint32Array;
  queue: Int32Array;
  stamp: number;
}

interface Primed3DCoreApi {
  computeFaceNormals(positions: ArrayLike<number>, faceCount: number): Float32Array;
  computeCentroids(positions: ArrayLike<number>, faceCount: number): Float32Array;
  buildAdjacency(positions: ArrayLike<number>, faceCount: number, precision: number): FaceAdjacency;
  angleFill(
    startFace: number,
    adjacency: FaceAdjacency,
    normals: Float32Array,
    maxAngleRadians: number
  ): Set<number>;
  collectSurfaceBrush(
    startFace: number,
    px: number,
    py: number,
    pz: number,
    radius: number,
    adjacency: FaceAdjacency,
    normals: Float32Array,
    centroids: Float32Array,
    visitFace: FaceVisitor
  ): number;
  collectConnectedColorFill(
    startFace: number,
    faceColors: Float32Array,
    adjacency: FaceAdjacency,
    visitFace: FaceVisitor
  ): number;
  collectSphereBrush(
    px: number,
    py: number,
    pz: number,
    radius: number,
    faceCount: number,
    centroids: Float32Array,
    visitFace: FaceVisitor
  ): number;
}

const scratch: TraversalScratch = {
  visited: new Uint32Array(0),
  queue: new Int32Array(0),
  stamp: 0,
};

function ensureScratch(faceCount: number): TraversalScratch {
  if (scratch.visited.length < faceCount) {
    scratch.visited = new Uint32Array(faceCount);
    scratch.queue = new Int32Array(faceCount);
    scratch.stamp = 0;
  }
  scratch.stamp++;
  if (scratch.stamp === 0xffffffff) {
    scratch.visited.fill(0);
    scratch.stamp = 1;
  }
  return scratch;
}

function computeFaceNormals(positions: ArrayLike<number>, faceCount: number): Float32Array {
  const normals = new Float32Array(faceCount * 3);
  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) {
    const i9 = faceIndex * 9;
    const e1x = positions[i9 + 3] - positions[i9];
    const e1y = positions[i9 + 4] - positions[i9 + 1];
    const e1z = positions[i9 + 5] - positions[i9 + 2];
    const e2x = positions[i9 + 6] - positions[i9];
    const e2y = positions[i9 + 7] - positions[i9 + 1];
    const e2z = positions[i9 + 8] - positions[i9 + 2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const invLen = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    const i3 = faceIndex * 3;
    normals[i3] = nx * invLen;
    normals[i3 + 1] = ny * invLen;
    normals[i3 + 2] = nz * invLen;
  }
  return normals;
}

function computeCentroids(positions: ArrayLike<number>, faceCount: number): Float32Array {
  const centroids = new Float32Array(faceCount * 3);
  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) {
    const i9 = faceIndex * 9;
    const i3 = faceIndex * 3;
    centroids[i3] = (positions[i9] + positions[i9 + 3] + positions[i9 + 6]) / 3;
    centroids[i3 + 1] = (positions[i9 + 1] + positions[i9 + 4] + positions[i9 + 7]) / 3;
    centroids[i3 + 2] = (positions[i9 + 2] + positions[i9 + 5] + positions[i9 + 8]) / 3;
  }
  return centroids;
}

function buildAdjacency(positions: ArrayLike<number>, faceCount: number, precision: number): FaceAdjacency {
  const edgeToFaces = new Map<string, number[]>();

  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) {
    const faceOffset = faceIndex * 9;
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex++) {
      const a = faceOffset + edgeIndex * 3;
      const b = faceOffset + ((edgeIndex + 1) % 3) * 3;
      const ax = Math.round(positions[a] * precision);
      const ay = Math.round(positions[a + 1] * precision);
      const az = Math.round(positions[a + 2] * precision);
      const bx = Math.round(positions[b] * precision);
      const by = Math.round(positions[b + 1] * precision);
      const bz = Math.round(positions[b + 2] * precision);
      const aKey = `${ax},${ay},${az}`;
      const bKey = `${bx},${by},${bz}`;
      const edgeKey = aKey < bKey ? `${aKey}|${bKey}` : `${bKey}|${aKey}`;
      const faces = edgeToFaces.get(edgeKey);
      if (faces) faces.push(faceIndex);
      else edgeToFaces.set(edgeKey, [faceIndex]);
    }
  }

  const adjacency: FaceAdjacency = new Map();
  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) adjacency.set(faceIndex, new Set<number>());

  for (const faces of edgeToFaces.values()) {
    for (let i = 0; i < faces.length; i++) {
      const a = faces[i];
      const adjA = adjacency.get(a)!;
      for (let j = i + 1; j < faces.length; j++) {
        const b = faces[j];
        adjA.add(b);
        adjacency.get(b)!.add(a);
      }
    }
  }

  return adjacency;
}

function angleFill(
  startFace: number,
  adjacency: FaceAdjacency,
  normals: Float32Array,
  maxAngleRadians: number
): Set<number> {
  const faceCount = (normals.length / 3) | 0;
  if (startFace < 0 || startFace >= faceCount) return new Set<number>();

  const { visited, queue, stamp } = ensureScratch(faceCount);
  const result = new Set<number>();
  const threshold = Math.cos(maxAngleRadians);
  const s3 = startFace * 3;
  const snx = normals[s3];
  const sny = normals[s3 + 1];
  const snz = normals[s3 + 2];
  let head = 0;
  let tail = 0;

  visited[startFace] = stamp;
  queue[tail++] = startFace;
  result.add(startFace);

  while (head < tail) {
    const faceIndex = queue[head++];
    const neighbors = adjacency.get(faceIndex);
    if (!neighbors) continue;

    for (const neighbor of neighbors) {
      if (visited[neighbor] === stamp) continue;
      visited[neighbor] = stamp;
      const n3 = neighbor * 3;
      if (snx * normals[n3] + sny * normals[n3 + 1] + snz * normals[n3 + 2] >= threshold) {
        result.add(neighbor);
        queue[tail++] = neighbor;
      }
    }
  }

  return result;
}

function collectSurfaceBrush(
  startFace: number,
  px: number,
  py: number,
  pz: number,
  radius: number,
  adjacency: FaceAdjacency,
  normals: Float32Array,
  centroids: Float32Array,
  visitFace: FaceVisitor
): number {
  const faceCount = (normals.length / 3) | 0;
  if (startFace < 0 || startFace >= faceCount) return 0;

  const { visited, queue, stamp } = ensureScratch(faceCount);
  const r2 = radius * radius;
  const s3 = startFace * 3;
  const snx = normals[s3];
  const sny = normals[s3 + 1];
  const snz = normals[s3 + 2];
  let head = 0;
  let tail = 0;
  let count = 0;

  visited[startFace] = stamp;
  queue[tail++] = startFace;
  visitFace(startFace);
  count++;

  while (head < tail) {
    const faceIndex = queue[head++];
    const neighbors = adjacency.get(faceIndex);
    if (!neighbors) continue;

    for (const neighbor of neighbors) {
      if (visited[neighbor] === stamp) continue;
      visited[neighbor] = stamp;
      const n3 = neighbor * 3;
      if (normals[n3] * snx + normals[n3 + 1] * sny + normals[n3 + 2] * snz < 0) continue;

      const dx = centroids[n3] - px;
      const dy = centroids[n3 + 1] - py;
      const dz = centroids[n3 + 2] - pz;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        visitFace(neighbor);
        count++;
        queue[tail++] = neighbor;
      }
    }
  }

  return count;
}

function collectConnectedColorFill(
  startFace: number,
  faceColors: Float32Array,
  adjacency: FaceAdjacency,
  visitFace: FaceVisitor
): number {
  const faceCount = (faceColors.length / 3) | 0;
  if (startFace < 0 || startFace >= faceCount) return 0;

  const { visited, queue, stamp } = ensureScratch(faceCount);
  const s3 = startFace * 3;
  const sr = faceColors[s3];
  const sg = faceColors[s3 + 1];
  const sb = faceColors[s3 + 2];
  let head = 0;
  let tail = 0;
  let count = 0;

  visited[startFace] = stamp;
  queue[tail++] = startFace;

  while (head < tail) {
    const faceIndex = queue[head++];
    const i3 = faceIndex * 3;
    if (
      Math.abs(faceColors[i3] - sr) >= 0.01 ||
      Math.abs(faceColors[i3 + 1] - sg) >= 0.01 ||
      Math.abs(faceColors[i3 + 2] - sb) >= 0.01
    ) {
      continue;
    }

    visitFace(faceIndex);
    count++;

    const neighbors = adjacency.get(faceIndex);
    if (!neighbors) continue;
    for (const neighbor of neighbors) {
      if (visited[neighbor] === stamp) continue;
      visited[neighbor] = stamp;
      queue[tail++] = neighbor;
    }
  }

  return count;
}

function collectSphereBrush(
  px: number,
  py: number,
  pz: number,
  radius: number,
  faceCount: number,
  centroids: Float32Array,
  visitFace: FaceVisitor
): number {
  const r2 = radius * radius;
  let count = 0;
  for (let faceIndex = 0; faceIndex < faceCount; faceIndex++) {
    const i3 = faceIndex * 3;
    const dx = centroids[i3] - px;
    const dy = centroids[i3 + 1] - py;
    const dz = centroids[i3 + 2] - pz;
    if (dx * dx + dy * dy + dz * dz <= r2) {
      visitFace(faceIndex);
      count++;
    }
  }
  return count;
}

(globalThis as typeof globalThis & { Primed3DCore: Primed3DCoreApi }).Primed3DCore = {
  computeFaceNormals,
  computeCentroids,
  buildAdjacency,
  angleFill,
  collectSurfaceBrush,
  collectConnectedColorFill,
  collectSphereBrush,
};
