// SPDX-License-Identifier: MIT
// Copyright (c) 2026 YG
fn main() {
    println!("cargo:rerun-if-changed=../app/assets/douyin.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = winresource::WindowsResource::new();
        let ico = std::path::Path::new("../app/assets/douyin.ico");
        if ico.exists() {
            res.set_icon(ico.to_str().unwrap());
        }
        res.set("ProductName", "Douyin Web Desktop");
        res.set("FileDescription", "Douyin Web Desktop Launcher");
        res.compile().expect("Failed to compile Windows resources");
    }
}
