export { TITAN_MOTION_GLOBAL, type MarkKind, type PageMark, type TitanMotionApi } from './protocol.js'
export { VIRTUAL_TIME_SCRIPT, type VirtualTimeApi } from './virtual-time.js'
export {
  captureFrame,
  FontLoadError,
  launch,
  openCapturePage,
  retryScreenshot,
  screenshotFrame,
  settleFonts,
  withBrowser,
  withCapturePage,
  type CapturePage,
  type FontState,
  type PageOptions,
  type Viewport,
} from './capture.js'
export { captureFrames, type FramesOptions, type FramesResult } from './frames.js'
export { stills, type StillsOptions } from './stills.js'
export { mixAudio, startEncoder, type Encoder, type MixSegment } from './encode.js'
export {
  changedPixels,
  checkPops,
  HALVING_RATIO,
  isPop,
  measureHalving,
  MIN_POP_CHANGE,
  type FrameDelta,
  type HalvingMeasure,
  type PopCheckOptions,
  type PopFinding,
  type PopReport,
  type RgbaFrame,
  type SeekFrame,
} from './pops.js'
