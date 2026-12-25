<script setup lang="ts">
import { useId } from 'vue';

// Scope the SVG gradients and reusable shapes to this component instance.
const id = useId();
const paint = (name: string) => `url(#${id}-${name})`;
</script>

<template>
  <svg
    class="lake-scene"
    viewBox="0 0 800 360"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient :id="id + '-sky'" x2="0" y2="1">
        <stop stop-color="var(--scene-sky)" />
        <stop offset=".68" stop-color="var(--horizon)" />
        <stop offset="1" stop-color="var(--light)" />
      </linearGradient>
      <linearGradient :id="id + '-lake'" x2=".22" y2="1">
        <stop stop-color="var(--horizon)" />
        <stop offset=".38" stop-color="var(--lake)" />
        <stop offset="1" stop-color="var(--water)" />
      </linearGradient>
      <linearGradient :id="id + '-reflection'" x2="0" y2="1">
        <stop stop-color="var(--sun)" stop-opacity=".75" />
        <stop offset="1" stop-color="var(--sun)" stop-opacity="0" />
      </linearGradient>
      <path
        :id="id + '-pine'"
        d="M0 0l-1-10-9 2 6-9-5 1 6-11-4 1 5-10-3 1 5-18 4 17-2-1 5 12-4-2 5 11-4-1 6 9-9-2L1 0Z"
      />
      <g :id="id + '-grove'">
        <use :href="'#' + id + '-pine'" transform="translate(0 -1) scale(.54)" />
        <use :href="'#' + id + '-pine'" transform="translate(10 2) scale(.84)" />
        <use :href="'#' + id + '-pine'" transform="translate(21 2) scale(.66)" />
        <use :href="'#' + id + '-pine'" transform="translate(35) scale(1.2)" />
        <use :href="'#' + id + '-pine'" transform="translate(48 2) scale(.72)" />
        <use :href="'#' + id + '-pine'" transform="translate(59 2) scale(.96)" />
      </g>
    </defs>
    <path :fill="paint('sky')" d="M0 0h800v203H0z" />
    <circle cx="492" cy="94" r="62" fill="var(--sun)" opacity=".13" />
    <circle cx="492" cy="94" r="47" fill="var(--sun)" opacity=".2" />
    <circle cx="492" cy="94" r="35" fill="var(--sun)" />
    <g fill="var(--light)">
      <path opacity=".74" d="M546 79q9-5 29-6 9-12 28-8 20-23 47 0 21-3 29 5l47 5-89 3z" />
      <path
        opacity=".55"
        d="M96 85q20-5 47-5 19-21 44-9 10-4 20 5l50 5zM368 111l41-5q16-7 33-2l55 4z"
      />
    </g>
    <path
      fill="var(--far)"
      d="M0 170l90-54 51 13 43-9 17 4 32-8 53 11 24-5 62 17 17-5 22 4 54-22 12 3 18-5 43 12 55-32 49 20 80-26 78 23v100H0z"
    />
    <path
      fill="var(--ridge)"
      d="M0 106l71-15 60 27 32-3 39 15 21-2 36 17 52 6 17 9 80 10 69 34H0zM414 198l48-20 32-7 65-36 27-5 46-29 23 3 66-40 39 11 40-16v147H414z"
    />
    <path
      fill="var(--horizon)"
      opacity=".43"
      d="M495 169l66-34 25-5 46-29 24 3 65-40-49 56-13 2-34 16 19-29-27 18-13 15z"
    />
    <path
      fill="var(--slope)"
      d="M0 124l41-9 68 23 29-3 56 16 54 11 20 8 36 4 32 12 84 12-420 6zM510 199l49-15 40-7 65-39 30-9 47-28 23 2 36-11v109z"
    />
    <path
      fill="var(--shore)"
      d="M0 148q55 5 102 27l26-1 45 10 56 5 34 12H0zM528 202q55-15 106-17l32-11 22-2 34-17 78-26v74z"
    />
    <path :fill="paint('lake')" d="M0 199h800v161H0z" />
    <path
      fill="var(--slope)"
      opacity=".2"
      d="M0 199h414l-15 4-116 4 34 4-98 6 59 3-50 3-64 23L0 260zM800 199H540l73 6-28 2 73 4-9 9 151 36z"
    />
    <path
      :fill="paint('reflection')"
      d="M465 199h60l-18 5 16 2-8 5 18 3-31 3 38 5-32 2 27 5-9 4 26 4-14 3 21 7-42 2 17 4-20 5 26 11-97 14 13-23-29-7 45-7-38-1 19-6-14-4 30-4-27-5 37-3-30-6 36-3-28-5 14-5z"
    />
    <g stroke="var(--light)" stroke-linecap="round" opacity=".8">
      <path
        stroke-width="2"
        d="M279 204h102m24 7h48m128 6h29m-141-14h38m-54 14h55m-32 11h62m-85 12h26m-73 15h45m-338-24h66m120 2h15m196 18h42m-228 29h31m-122 6h48m328 17h37m-84 4h29"
      />
      <path
        d="M72 208h74m134 7h52m28 8h38m-228 24h75m26 2h20m223-36h37m-10 14h72m-212 44h133m-32 12h29m-413 32h123m-47-10h30m186 13h50m-178 22h128"
      />
    </g>
    <g stroke="var(--ink)" stroke-width="2.5" stroke-linecap="round">
      <path d="M277 54q10-3 18 5 2-9 15-14M332 79q8-2 14 3 3-7 11-9M373 39q6-1 10 4 2-6 10-8" />
    </g>
    <!-- A folded paper boat and its broken reflection. -->
    <g transform="translate(386 260)">
      <path d="M-66 1h158m-132 6h85m-28 6h38" stroke="var(--light)" stroke-width="2" />
      <path
        fill="var(--ink)"
        opacity=".17"
        d="M-47 4h94l7 7-37 1 28 3-15 4 9 5-35 9-31-11 16-3-34-3 12-5-22-1z"
      />
      <path fill="var(--fold)" d="M-72-32L0-19l72-13L37 0h-77z" />
      <path fill="var(--paper)" d="M-37-8 2-62l36 54z" />
      <path fill="var(--shade)" d="M2-62 0-10l38 2z" />
      <path fill="var(--paper)" d="M-72-32 0-11l72-21L37 0h-77z" />
      <path fill="var(--shade)" d="M-72-32 0-11l37 11h-77z" />
      <path d="M-40 0h77" stroke="var(--fold)" />
    </g>
    <g fill="var(--shore)">
      <use :href="'#' + id + '-grove'" transform="translate(108 218) scale(.66)" />
      <use :href="'#' + id + '-grove'" transform="translate(156 222) scale(.45)" />
      <use :href="'#' + id + '-grove'" transform="translate(654 212) scale(.55)" />
      <use :href="'#' + id + '-grove'" transform="translate(689 205) scale(.79)" />
      <path d="M0 162l97 43 34 2 78 18H0zM800 149l-68 37-19 2-20 13-72 17h179z" />
    </g>
    <g fill="var(--ink)">
      <use :href="'#' + id + '-grove'" transform="translate(2 242) scale(1.6)" />
      <use :href="'#' + id + '-grove'" transform="translate(96 256) scale(.87)" />
      <path d="M0 208l113 36 44 10 50 25-114-8L0 282z" />
      <use :href="'#' + id + '-grove'" transform="translate(611 288) scale(.97)" />
      <use :href="'#' + id + '-grove'" transform="translate(670 262) scale(1.44)" />
      <use :href="'#' + id + '-pine'" transform="translate(783 259) scale(3.25)" />
      <path d="M800 210l-83 26-49 29-61 13-59 20-21 16 161-16 112 7z" />
    </g>
    <g fill="var(--near)">
      <use :href="'#' + id + '-grove'" transform="translate(0 337) scale(2.8)" />
      <use :href="'#' + id + '-grove'" transform="translate(166 357) scale(1.1)" />
      <use :href="'#' + id + '-grove'" transform="translate(648 356) scale(1.55)" />
      <use :href="'#' + id + '-pine'" transform="translate(765 355) scale(3.3)" />
      <path d="M0 271l67 33 55 3 84 31 92 22H0zM800 270l-106 50-41 7-24 15-70 18h241z" />
    </g>
  </svg>
</template>

<style scoped>
.lake-scene {
  --horizon: #fff4e8;
  --sun: #ffb373;
  --light: #fff;
  --far: #dddff4;
  --ridge: #b5c9f1;
  --slope: #94afe5;
  --shore: #748ed4;
  --lake: #bdd9f6;
  --water: #83ade4;
  --ink: #4b67b6;
  --near: #324d93;
  --paper: #fffdf5;
  --shade: #d4e4ff;
  --fold: #7896c7;
  display: block;
  pointer-events: none;
}
:global([data-theme='dark'] .lake-scene) {
  --horizon: #997f99;
  --sun: #ffe4bd;
  --light: #ccd9ff;
  --far: #6c6892;
  --ridge: #565b86;
  --slope: #3a4875;
  --shore: #2c3963;
  --lake: #5e6e9f;
  --water: #30416f;
  --ink: #1e2c52;
  --near: #16203d;
}
</style>
