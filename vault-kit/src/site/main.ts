import { mount } from "../viz"

// Site runtime: the Viz transformer turns each ```viz block into
// <div class="vk-mount" data-viz="<source>">. Mount them on first load and after every SPA navigation.
function mountAll() {
  for (const el of document.querySelectorAll<HTMLElement>(".vk-mount:not([data-mounted])")) {
    el.dataset.mounted = "true"
    mount(el, el.dataset.viz ?? "")
  }
}
document.addEventListener("nav", mountAll)
mountAll()
