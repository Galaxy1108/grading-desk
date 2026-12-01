(function () {
  "use strict";

  var form = document.getElementById("form");
  var err = document.getElementById("err");
  var go = document.getElementById("go");
  var next = new URLSearchParams(location.search).get("next") || "/";
  if (!/^\/(?!\/)/.test(next)) next = "/";

  function fail(msg) {
    err.textContent = msg;
    err.classList.add("on");
    go.disabled = false;
    go.textContent = "登录";
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    err.classList.remove("on");
    go.disabled = true;
    go.textContent = "登录中…";
    try {
      var res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: form.username.value.trim(),
          password: form.password.value
        })
      });
      var body = await res.json().catch(function () { return {}; });
      if (res.ok) {
        location.replace(next);
        return;
      }
      fail(body.message || (res.status === 429 ? "尝试次数过多，请稍后再试" : "登录失败"));
    } catch (ex) {
      fail("网络错误，请重试");
    }
  });
})();
