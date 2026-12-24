const words = document.querySelector("#copy-code")?.dataset;
if (words && navigator.clipboard) document.addEventListener("click", async (e) => {
  const button = e.target.closest?.(".copy-code");
  if (!button) return;
  await navigator.clipboard.writeText(button.previousElementSibling.textContent);
  button.textContent = words.done;
  setTimeout(() => { button.textContent = words.copy; }, 2000);
});
// Posts can arrive later, for example in the preview
const add = () => { for (const pre of document.querySelectorAll(".prose pre:not(.copy-box > pre)")) {
  const box = Object.assign(document.createElement("div"), { className: "copy-box" });
  pre.replaceWith(box);
  box.append(pre, Object.assign(document.createElement("button"), { type: "button", className: "copy-code btn quiet small", textContent: words.copy }));
} };
if (words && navigator.clipboard) { add(); new MutationObserver(add).observe(document.querySelector("main"), { childList: true, subtree: true }); }
