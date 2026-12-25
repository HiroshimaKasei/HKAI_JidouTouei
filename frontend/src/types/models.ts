export type PromptPoint = {
  x: number;
  y: number;
  label: 0 | 1;
};

export type SampleTransform = {
  tx: number;
  ty: number;
  rotationDeg: number;
  visible: boolean;
  color: string;
};

export type SampleStyle = {
  color: string;
  lineType: "solid" | "dashed" | "dash_dot";
  widthMm: number;
};

export type SampleData = {
  sampleId: string;
  captureId: string;
  pageNumber: number;
  width: number;
  height: number;
  prompts: PromptPoint[];
  outerContours: number[][][];
  holeContours: number[][][];
  transform: SampleTransform;
  style: SampleStyle;
  capturePngHex?: string;
  maskPngHex?: string;
  contourBwPngHex?: string;
  captureFile?: string;
  maskFile?: string;
  contourBwFile?: string;
};

// Flattening and cropping by the plate reference (settings > camera calibration).
export type Flattening = { state: "none" | "off" | "on" | "problem"; code: string };

export type CropState = "none" | "off" | "on" | "problem";

export type CameraStatus = {
  camera_connected: boolean;
  camera_name: string;
  camera_serial?: string;
  mode: "camera" | "test";
  last_error: string;
  // Why there is no picture; texts in cameraText.ts.
  error_code?: string;
  orientation_deg?: number;
  crop?: { state: CropState; crop: { width: number; height: number } | null };
  flattening?: Flattening;
};
