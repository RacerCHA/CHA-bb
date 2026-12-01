export type Asset = {
  name: string;
  title?: string;
  role: string;
  bytes: number;
  draft?: boolean;
  libraryId?: string;
  sourceRevision?: string;
};
export type Part = {
  name: string;
  role?: string;
  dimensionsMm: number[];
  nonManifoldEdges?: number;
  collections?: string[];
};
export type Revision = {
  id: string;
  number: number;
  label: string;
  createdAt: string;
  objects: Part[];
  files: Asset[];
  checks?: Record<string, boolean>;
  stepRoundTripValid?: boolean;
  printChecks?: { name: string; within300: boolean; closedMesh: boolean }[];
};
export type Project = {
  id: string;
  name: string;
  description: string;
  profile: string;
  latestRevision: string | null;
  sourceProject?: string | null;
  createdAt: string;
  updatedAt?: string;
};
export type Tile = Project & {
  pinned: boolean;
  cover?: Asset;
  parts: number;
  number: number;
};
export type Workspace = {
  project: Project;
  revision: Revision | null;
  history: Pick<Revision, "id" | "number" | "label">[];
  brief: string;
  drafts: Asset[];
  thread: string | null;
  camera: CameraView | null;
  reviews: Review[];
  references: LibraryRef[];
  approvedConcept: Asset | null;
};

export type CameraView = {
  view: string;
  camera: number[];
  target: number[];
  zoom: number;
  orthoSize?: number;
};
export type Review = {
  revision: string;
  created: string;
  shape: string;
  dimensions: string;
  assembly: string;
  fabrication: string;
};

export const stages = {
  layout: "Компоновка",
  concept: "Концепт",
  cad: "CAD",
  review: "Проверка",
  print: "Печать",
} as const;
export type Stage = keyof typeof stages;
export type LibraryRef = Asset & {
  libraryId: string;
  number: number | null;
  stages: Stage[];
  defaults: Stage[];
  uses: number;
};
