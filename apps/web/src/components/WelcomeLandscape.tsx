import { memo, useId } from "react";
import { useLocalStorage } from "@mantine/hooks";
import landscape from "../assets/ile-alatau.webp";

export function useWelcomeSnow() {
  return useLocalStorage<boolean>({ key: "uya.welcome.snow", defaultValue: true, getInitialValueInEffect: false });
}

// Two copies of each tile make a seamless loop. Only three layers move, with no render work per frame.
function Snow({ near }: { near?: boolean }) {
  const id = useId();
  return (
    <svg className={near ? "welcome-snow snow-near" : "welcome-snow"} viewBox="0 0 540 192" fill="currentColor">
      <defs>
        <path id={id + "-crystal"} fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"
          d="M0-6V6 M-5.2-3 5.2 3 M5.2-3-5.2 3 M-1.6-4.7 0-3l1.6-1.7 M-1.6 4.7 0 3l1.6 1.7 M-4.9-.9-2.6-1.5-3.3-3.8 M4.9.9 2.6 1.5 3.3 3.8 M-4.9.9-2.6 1.5-3.3 3.8 M4.9-.9 2.6-1.5 3.3-3.8" />
      </defs>
      {near ? (
        <g className="snow-drift snow-fast">
          <g id={id + "-front"}>
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="3.4"
              d="M33 51h0 M62 138h0 M111 77h0 M134 161h0 M168 25h0 M193 117h0 M241 72h0 M274 151h0 M304 18h0 M329 92h0 M363 166h0 M407 56h0 M438 143h0 M486 82h0 M507 13h0" />
            <use href={"#" + id + "-crystal"} transform="translate(86 18) rotate(12)" />
            <use href={"#" + id + "-crystal"} transform="translate(150 103) scale(.76) rotate(-14)" />
            <use href={"#" + id + "-crystal"} transform="translate(369 43) scale(.72)" />
            <use href={"#" + id + "-crystal"} transform="translate(470 171) rotate(-9)" />
          </g>
          <use href={"#" + id + "-front"} y="-192" />
        </g>
      ) : <>
        <g className="snow-drift snow-far">
          <path id={id + "-dust"} fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2.3"
            d="M19 93h0 M35 24h0 M53 74h0 M69 166h0 M86 103h0 M95 33h0 M111 135h0 M118 56h0 M136 11h0 M154 71h0 M174 138h0 M188 54h0 M206 106h0 M223 14h0 M238 157h0 M253 44h0 M277 104h0 M291 9h0 M313 49h0 M328 129h0 M348 84h0 M360 27h0 M382 151h0 M401 99h0 M414 10h0 M435 55h0 M447 119h0 M459 172h0 M467 22h0 M481 99h0 M497 61h0 M510 138h0 M524 39h0" />
          <use href={"#" + id + "-dust"} y="-192" />
        </g>
        <g className="snow-drift snow-mid">
          <g id={id + "-flakes"}>
            <path fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="3"
              d="M23 162h0 M38 63h0 M73 101h0 M91 175h0 M119 39h0 M138 119h0 M152 159h0 M176 80h0 M198 13h0 M220 67h0 M242 126h0 M265 36h0 M288 88h0 M311 172h0 M332 59h0 M351 116h0 M375 14h0 M399 80h0 M422 147h0 M441 35h0 M473 110h0 M495 170h0 M513 52h0" />
            <use href={"#" + id + "-crystal"} transform="translate(60 29) scale(.72)" />
            <use href={"#" + id + "-crystal"} transform="translate(216 166) rotate(15)" />
            <use href={"#" + id + "-crystal"} transform="translate(478 62) scale(.9) rotate(-12)" />
          </g>
          <use href={"#" + id + "-flakes"} y="-192" />
        </g>
      </>}
    </svg>
  );
}

export const WelcomeLandscape = memo(function WelcomeLandscape() {
  const [snow] = useWelcomeSnow();
  return (
    <div className="welcome-landscape" aria-hidden="true">
      {snow && <Snow />}
      <img src={landscape} alt="" width={1320} height={440} draggable={false} />
      {snow && <Snow near />}
    </div>
  );
});
