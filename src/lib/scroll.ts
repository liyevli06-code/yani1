import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);

let lenis: Lenis | null = null;

/** Sets up Lenis smooth scrolling once at the app root, wired into GSAP's own ticker and
 *  ScrollTrigger so GSAP-driven scroll animations stay in sync with Lenis's scroll position.
 *  Returns a cleanup function. */
export function initSmoothScroll(): () => void {
  if (lenis) return () => {};

  lenis = new Lenis({
    autoRaf: false,
  });

  lenis.on("scroll", ScrollTrigger.update);

  gsap.ticker.add((time) => {
    lenis?.raf(time * 1000);
  });
  gsap.ticker.lagSmoothing(0);

  return () => {
    lenis?.destroy();
    lenis = null;
  };
}

export { ScrollTrigger };
