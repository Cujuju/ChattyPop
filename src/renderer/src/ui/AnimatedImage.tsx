// Animated pictures (GIF, APNG, animated WebP) as Discord shows them: animated while the owner can look (looking.ts),
// else its still (the first frame), which the host serves.
import { Show, createEffect, createSignal, on, splitProps, type Accessor, type JSX } from 'solid-js';
import { emojiUrl, type CustomEmoji } from '@shared/emoji';
import { createLooking } from './looking';

export interface AnimatedImageProps extends Omit<JSX.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'ref' | 'onError'> {
  src: string | undefined;
  /** The still shown while the owner can't look; none: always `src`. */
  still?: string;
  ref?: (el: HTMLImageElement) => void;
  /**
   * Holds the picture back until `start` is called (a long list's SeenLoading.whenSeen); none: it is asked for at once.
   * Until decoded, an empty box of the image's class stands in.
   */
  whenSeen?: (placeholder: Element, start: () => void) => void;
}

/**
 * Resolves once `src` is decoded (or failed), so an <img> then paints it whole. An unloaded <img> paints a broken-image
 * icon and builds 3 fallback elements (measured: hundreds per picker open).
 */
const decoded = (src: string | undefined): Promise<void> => {
  if (!src) return Promise.resolve();
  const picture = new Image();
  picture.src = src;
  return picture.decode().catch(() => undefined);
};

/** An <img> that is animated only while the owner can look at it. A still that fails to load gives way to `src`. */
export function AnimatedImage(props: AnimatedImageProps) {
  const [own, rest] = splitProps(props, ['src', 'still', 'ref', 'whenSeen']);
  const [looking, setLooking] = createSignal<Accessor<boolean>>(() => false);
  const [stillFailed, setStillFailed] = createSignal(false);
  createEffect(on(() => own.still, () => setStillFailed(false), { defer: true }));
  const shown = (): string | undefined => (own.still && !stillFailed() && !looking()() ? own.still : own.src);
  const image = (): JSX.Element => (
    <img
      {...rest}
      ref={(el) => {
        setLooking(() => createLooking(el));
        own.ref?.(el);
      }}
      src={shown()}
      onError={() => own.still && shown() === own.still && setStillFailed(true)}
    />
  );
  const whenSeen = own.whenSeen;
  if (!whenSeen) return image();
  const [ready, setReady] = createSignal(false);
  // A failed picture shows too: its <img> then tells of the failure, as any other does.
  const placeholder = (el: Element): void => whenSeen(el, () => void decoded(shown()).then(() => setReady(true)));
  return (
    <Show when={ready()} fallback={<span ref={placeholder} class={rest.class} aria-hidden="true" />}>
      {image()}
    </Show>
  );
}

/** A custom emoji, an animated one moving only while the owner can look. */
export function EmojiImage(props: Omit<AnimatedImageProps, 'src' | 'still'> & { emoji: Pick<CustomEmoji, 'id' | 'animated'> }) {
  const [own, rest] = splitProps(props, ['emoji']);
  return <AnimatedImage {...rest} src={emojiUrl(own.emoji)} still={own.emoji.animated ? emojiUrl({ id: own.emoji.id, animated: false }) : undefined} />;
}
