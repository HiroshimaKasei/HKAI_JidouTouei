// The microphone and the speaker of AI-chan, drawn like the icons of the header.
type Props = { size?: number };

const frame = (size: number) => ({
  width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true,
} as const);

export const MicrophoneIcon = ({ size = 16 }: Props) => (
  <svg {...frame(size)}><rect x="5.7" y="1.5" width="4.6" height="8" rx="2.3" /><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2M5.5 14.5h5" /></svg>
);

export const SpeakerIcon = ({ size = 16, on }: Props & { on: boolean }) => (
  <svg {...frame(size)}>
    <path d="M1.7 6h2.5L7.7 3v10L4.2 10H1.7z" />
    <path d={on ? "M10.3 5.8a3 3 0 0 1 0 4.4M12.3 3.9a5.8 5.8 0 0 1 0 8.2" : "M10.5 6.2l3.6 3.6M14.1 6.2l-3.6 3.6"} />
  </svg>
);
