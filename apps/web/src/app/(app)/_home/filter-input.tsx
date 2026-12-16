"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../design-system/button";
import { Input } from "../../../design-system/input";
import { homeHref } from "../../../server/dashboard/home-params";
import {
  type HomeParams,
  type HomeView,
  MAX_HOME_QUERY_LENGTH,
} from "../../../server/dashboard/home-types";
import { createFilterController, normalizeFilter } from "./filter-controller";

const FILTER_ANNOUNCEMENT_DELAY_MS = 450;
const FILTER_INPUT_ID = "home-filter-input";

export function FilterInput({ params }: { params: HomeParams }) {
  const router = useRouter();
  const [value, setValue] = useState(params.q);
  const [filter] = useState(() =>
    createFilterController({
      params,
      navigate: (href) => router.replace(href as Route, { scroll: false }),
    }),
  );
  const latest = useRef(params);

  useEffect(() => {
    latest.current = params;
  });

  const href = homeHref(params);
  useEffect(() => {
    void href;
    const text = filter.rendered(latest.current);
    if (text !== null) setValue((shown) => (normalizeFilter(shown) === text ? shown : text));
  }, [filter, href]);

  useEffect(() => {
    const cancel = () => filter.cancel();
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      filter.cancel();
    };
  }, [filter]);

  return (
    <Input
      className="home-filter"
      id={FILTER_INPUT_ID}
      type="search"
      label="Filter Plans and Sessions"
      placeholder="parser, codex, PLAN-3, chore/deps…"
      maxLength={MAX_HOME_QUERY_LENGTH}
      autoComplete="off"
      value={value}
      onBlur={() => {
        if (document.hasFocus()) filter.blur();
      }}
      onChange={(event) => {
        setValue(event.target.value);
        filter.edit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) {
          return;
        }
        event.preventDefault();
        filter.submit(event.currentTarget.value);
      }}
    />
  );
}

export function ViewTitle({ view, title }: { view: HomeView; title: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(view);
  useEffect(() => {
    if (previous.current !== view && document.activeElement === document.body) {
      heading.current?.focus();
    }
    previous.current = view;
  }, [view]);

  return (
    <h1 ref={heading} tabIndex={-1} className="home-title">
      {title}
    </h1>
  );
}

export function ClearFilters({ href }: { href: Route }) {
  return (
    <Button
      variant="quiet"
      icon="close"
      href={href}
      onClick={() => document.getElementById(FILTER_INPUT_ID)?.focus()}
    >
      Clear filters
    </Button>
  );
}

export function FilterStatus({ filterKey, text }: { filterKey: string; text: string }) {
  const [announced, setAnnounced] = useState({ filterKey, text: "" });
  useEffect(() => {
    if (announced.filterKey === filterKey) return;
    const timer = window.setTimeout(
      () => setAnnounced({ filterKey, text }),
      FILTER_ANNOUNCEMENT_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [announced.filterKey, filterKey, text]);

  return (
    <p
      aria-live="polite"
      aria-atomic="true"
      className="home-sr-only"
      data-testid="home-filter-status"
    >
      {announced.text}
    </p>
  );
}
