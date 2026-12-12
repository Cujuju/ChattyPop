// Animated pictures (GIF, APNG, animated WebP) as Discord shows them: animated while the owner can look (looking.ts),
// else its still (the first frame), which the host serves.
import { Show, createEffect, createSignal, on, splitProps, type Accessor, type JSX } from 'solid-js';
import { emojiUrl, type CustomEmoji } from '@shared/emoji';
import { decodePicture, isDecoded } from './decodedPictures';
import { createLooking } from './looking';

export interface AnimatedImageProps extends Omit<JSX.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'ref' | 'onError'> {
  src: string | undefined;
  /** The still shown while the owner can't look; none: always `src`. */
  still?: string;
  ref?: (el: HTMLImageElement) => void;
  /**
   * Holds the picture back until `start` is called (a long list's SeenLoading.whenSeen); none: it is asked for at once.
   * Until decoded, an empty box of the image's class stands in: an unloaded <img> paints a broken-image icon and builds
   * 3 fallback elements (measured: hundreds per emoji picker open). A picture decoded before shows at once.
   */
  whenSeen?: (placeholder: Element, start: () => void) => void;
}

/** An <img> animated only while the owner can look at it. A still or animation that fails to load gives way to the other. */
export function AnimatedImage(props: AnimatedImageProps) {
  const [own, rest] = splitProps(props, ['src', 'still', 'ref', 'whenSeen']);
  const [looking, setLooking] = createSignal<Accessor<boolean>>(() => false);
  const [stillFailed, setStillFailed] = createSignal(false);
  const [moveFailed, setMoveFailed] = createSignal(false);
  createEffect(on(() => own.still, () => setStillFailed(false), { defer: true }));
  createEffect(on(() => own.src, () => setMoveFailed(false), { defer: true }));
  const shown = (): string | undefined => (own.still && !stillFailed() && (moveFailed() || !looking()()) ? own.still : own.src);
  const failed = (): void => {
    if (!own.still) return;
    if (shown() === own.still) setStillFailed(true);
    else setMoveFailed(true);
  };
  const image = (): JSX.Element => (
    <img
      {...rest}
      ref={(el) => {
        setLooking(() => createLooking(el));
        own.ref?.(el);
      }}
      src={shown()}
      onError={failed}
    />
  );
  const [ready, setReady] = createSignal(!own.whenSeen || isDecoded(shown()));
  /** Shows the first picture that decodes, the still or the animation; neither: the empty box stays. */
  const start = async (): Promise<void> => {
    if (await decodePicture(shown())) return void setReady(true);
    if (!own.still) return;
    failed();
    if (await decodePicture(shown())) setReady(true);
  };
  const placeholder = (el: Element): void => own.whenSeen?.(el, () => void start());
  return (
    <Show when={ready()} fallback={<span ref={placeholder} class={rest.class} aria-hidden="true" />}>
      {image()}
    </Show>
  );
}

/** A `whenSeen` that asks for the picture at once: it still shows only once decoded. */
export const atOnce: NonNullable<AnimatedImageProps['whenSeen']> = (_placeholder, start) => start();

/** A custom emoji's picture shown first: its still, when animated. */
export const emojiFirstUrl = (emoji: Pick<CustomEmoji, 'id'>): string => emojiUrl({ id: emoji.id, animated: false });

/** A custom emoji, an animated one moving only while the owner can look. */
export function EmojiImage(props: Omit<AnimatedImageProps, 'src' | 'still'> & { emoji: Pick<CustomEmoji, 'id' | 'animated'> }) {
  const [own, rest] = splitProps(props, ['emoji']);
  return <AnimatedImage {...rest} src={emojiUrl(own.emoji)} still={own.emoji.animated ? emojiFirstUrl(own.emoji) : undefined} />;
}
