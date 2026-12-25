"use strict";

const returnButton = document.getElementById("returnButton");
if (returnButton) {
  returnButton.addEventListener("click", () => {
    browser.runtime.sendMessage({ type: "meet-popout:unpark" }).catch(() => {
      window.close();
    });
  });
}
