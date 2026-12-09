"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Input } from "../../../design-system/input";
import { homeHref } from "../../../server/dashboard/home-params";
import { type HomeParams, MAX_HOME_QUERY_LENGTH } from "../../../server/dashboard/home-types";
import { createFilterController, normalizeFilter } from "./filter-controller";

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
