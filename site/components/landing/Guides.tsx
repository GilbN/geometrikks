import { guidePath, guides } from "@/lib/guides";
import styles from "./Guides.module.css";

export function Guides() {
  return (
    <section id="guides" className={styles.guides}>
      <div className="wrap">
        <h2 className="section-title">Access log guides</h2>
        {guides.map((guide) => (
          <a className={styles.row} key={guide.slug} href={guidePath(guide.slug)}>
            <span className="mono">{guide.category}</span>
            <div>
              <h3>{guide.title}</h3>
              <p>{guide.description}</p>
            </div>
            <span aria-hidden="true">→</span>
          </a>
        ))}
      </div>
    </section>
  );
}
