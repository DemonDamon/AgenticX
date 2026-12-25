import { resolveProjectAvatarSrc } from "./project-avatars";

export type ProjectAvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

type Props = {
  avatarUrl?: string;
  name: string;
  seed?: string;
  size?: ProjectAvatarSize;
  className?: string;
};

function sizeClass(size: ProjectAvatarSize): string {
  switch (size) {
    case "xs":
      return "h-4 w-4 rounded";
    case "sm":
      return "h-6 w-6 rounded-md";
    case "md":
      return "h-9 w-9 rounded-lg";
    case "lg":
      return "h-12 w-12 rounded-xl";
    case "xl":
      return "h-[88px] w-[88px] rounded-2xl";
    default: {
      const _never: never = size;
      return _never;
    }
  }
}

export function ProjectAvatar({ avatarUrl, name, seed, size = "md", className }: Props) {
  const src = resolveProjectAvatarSrc(avatarUrl, seed ?? name);
  const merged = `${sizeClass(size)} object-cover shrink-0${className ? ` ${className}` : ""}`;
  return <img src={src} alt={name} className={merged} draggable={false} />;
}
