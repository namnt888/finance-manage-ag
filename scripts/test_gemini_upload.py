import re
import unittest
import build_gemini_upload as upload


class GeminiUploadTest(unittest.TestCase):
    def test_set_routes_each_source_skill_once_with_unique_bundle_names(self):
        files = upload.build()
        self.assertLessEqual(len(files), 10)
        self.assertTrue(all(path.name == "SKILL.md" for path in files))
        names = [re.search(r"^name: (.+)$", text, re.MULTILINE).group(1) for text in files.values()]
        self.assertEqual(len(names), len(set(names)))
        master = files[upload.OUTPUT / "SKILL.md"]
        for domain in upload.DOMAINS:
            bundle_name = f"finance-os-{domain}"
            bundle = files[upload.OUTPUT / bundle_name / "SKILL.md"]
            self.assertIn(f"`name: {bundle_name}`", master)
            for path in (upload.SKILLS / domain).glob("*/SKILL.md"):
                name, _ = upload.source_skill(path)
                self.assertEqual(bundle.count(f"## Nghiệp vụ `{name}`\n"), 1)
                self.assertIn(f"`{name}`", master)

    def test_relocated_links_resolve_to_the_original_target(self):
        source = upload.SKILLS / "banking" / "yield-interest" / "SKILL.md"
        destination = upload.OUTPUT / "finance-os-banking" / "SKILL.md"
        link = "[guide](../../../plans/sprint-8-samsung-vision-router/PLAN.md#section)"
        result = upload.relocate_links(link, source, destination)
        target = result.split("(", 1)[1].split("#", 1)[0]
        self.assertEqual(
            (destination.parent / target).resolve(),
            (source.parent / "../../../plans/sprint-8-samsung-vision-router/PLAN.md").resolve(),
        )
        self.assertEqual(upload.relocate_links("[site](https://example.test/a)", source, destination),
                         "[site](https://example.test/a)")


if __name__ == "__main__":
    unittest.main()
