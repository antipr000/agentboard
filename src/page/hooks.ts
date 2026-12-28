import type { Pt } from '../../shared/geometry';
import type { El } from '../../shared/types';

/** Set by the document page so the drawing layer can work with the text under it. */
export const pageHooks: {
  /** Pin a finished stroke or shape to the words it was drawn over. */
  attach?: (el: El) => El;
  /** A tap with the pen: move the typing cursor there. Returns false if it should be a dot instead. */
  tap?: (p: Pt) => boolean;
} = {};
