import Image from "next/image";
import { cx } from "./cx";

export const brandAssets = {
  mark: { src: "/brand/hivemind-mark.png", width: 122, height: 128 },
  wordmark: { src: "/brand/hivemind-wordmark.png", width: 506, height: 108 },
  lockup: { src: "/brand/hivemind-lockup.png", width: 600, height: 600 },
} as const;

function widthAt(asset: { width: number; height: number }, height: number): number {
  return Math.round((asset.width / asset.height) * height);
}

export type LogoProps = {
  mark?: boolean;
  wordmark?: boolean;
  height?: number;
  tile?: boolean;
  loading?: "eager" | "lazy";
  className?: string;
};

export function Logo({
  mark = true,
  wordmark = true,
  height = 28,
  tile = true,
  loading,
  className,
}: LogoProps) {
  const markHeight = wordmark ? Math.round((height * 32) / 28) : height;
  return (
    <span className={cx(tile ? "hm-logo-tile" : "hm-logo-bare", className)}>
      {mark ? (
        <Image
          src={brandAssets.mark.src}
          width={widthAt(brandAssets.mark, markHeight)}
          height={markHeight}
          alt={wordmark ? "" : "HiveMind"}
          loading={loading}
        />
      ) : null}
      {wordmark ? (
        <Image
          src={brandAssets.wordmark.src}
          width={widthAt(brandAssets.wordmark, height)}
          height={height}
          alt="HiveMind"
          loading={loading}
        />
      ) : null}
    </span>
  );
}

export type LogoLockupProps = {
  size?: number;
  loading?: "eager" | "lazy";
  decorative?: boolean;
  className?: string;
};

export function LogoLockup({
  size = 200,
  loading,
  decorative = false,
  className,
}: LogoLockupProps) {
  return (
    <Image
      src={brandAssets.lockup.src}
      width={size}
      height={size}
      alt={decorative ? "" : "HiveMind"}
      loading={loading}
      className={cx("hm-lockup", className)}
    />
  );
}
