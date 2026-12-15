declare module "segmentit" {
  export interface SegmentToken {
    w: string;
    /** segmentit 的词性位掩码，可能是一个或多个 */
    p?: number | number[];
  }

  export class Segment {
    doSegment(text: string, options: { simple: true; stripPunctuation?: boolean }): string[];
    doSegment(text: string, options?: { simple?: false; stripPunctuation?: boolean }): SegmentToken[];
  }

  export function useDefault(segment: Segment): Segment;
}
