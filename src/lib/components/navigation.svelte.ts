import { getContext, setContext } from "svelte";

export type Destination = {
  href: string;
  pathname: string;
};

export type NavigationPreview = {
  readonly pending: Destination | null;
  navigate: (
    href: string,
    options?: { replace?: boolean; scroll?: boolean },
  ) => void;
};

const KEY = Symbol("navigation-preview");

export function provideNavigation(nav: NavigationPreview) {
  setContext(KEY, nav);
}

export function useNavigationPreview(): NavigationPreview | null {
  return getContext<NavigationPreview>(KEY) ?? null;
}
