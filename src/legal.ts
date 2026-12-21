// Legal pages: table of contents behaviour and active-section highlight. The pages work without it.

const LG = window.matchMedia('(min-width: 1024px)');
const toc = document.querySelector<HTMLDetailsElement>('.toc details');
const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.toc a[href^="#"]'));

// The TOC is always open on large screens (sticky sidebar) and collapsed by default below.
function syncToc(): void {
  if (toc) toc.open = LG.matches;
}
syncToc();
LG.addEventListener('change', syncToc);

// Below lg, close the "On this page" panel after jumping to a section.
for (const a of links) {
  a.addEventListener('click', () => {
    if (toc && !LG.matches) toc.open = false;
  });
}
// The summary is not interactive in the sidebar layout.
toc?.querySelector('summary')?.addEventListener('click', (e) => {
  if (LG.matches) e.preventDefault();
});

// Active section: the last section whose heading has passed the top band of the viewport.
const sections = links
  .map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1))))
  .filter((el): el is HTMLElement => !!el);

if (sections.length && 'IntersectionObserver' in window) {
  const visible = new Set<HTMLElement>();
  let current: HTMLAnchorElement | null = null;

  const setActive = (id: string | null): void => {
    const next = id ? links.find((a) => a.hash === `#${id}`) ?? null : null;
    if (next === current) return;
    current?.classList.remove('is-active');
    current?.removeAttribute('aria-current');
    current = next;
    current?.classList.add('is-active');
    current?.setAttribute('aria-current', 'location');
  };

  const pick = (): void => {
    // Prefer the first visible section in document order; otherwise keep the one above the viewport.
    const inView = sections.filter((s) => visible.has(s));
    if (inView.length) return setActive(inView[0].id);
    const above = sections.filter((s) => s.getBoundingClientRect().top < 0);
    setActive(above.length ? above[above.length - 1].id : null);
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target as HTMLElement);
        else visible.delete(e.target as HTMLElement);
      }
      pick();
    },
    { rootMargin: '-72px 0px -55% 0px', threshold: 0 },
  );
  for (const s of sections) io.observe(s);
}
