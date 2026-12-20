import type Lenis from 'lenis';

declare global {
  interface Window {
    __lenis?: Lenis;
    __contourMotionBound?: boolean;
    __contourGridBound?: boolean;
  }
}

export {};
